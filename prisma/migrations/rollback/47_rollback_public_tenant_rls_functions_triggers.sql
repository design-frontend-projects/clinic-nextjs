-- ============================================================================
-- Rollback for Migration 47: Restore Public Tenant Functions, Triggers & Scoped RLS
-- ============================================================================
-- Restores the 9 `public` business/security functions (with pinned search_path),
-- the 5 business triggers on `public` tables, and scoped `public` RLS policies.
-- Intentionally omits the 2 dropped stale webhook triggers & hardcoded JWT.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Restore `public` security & business functions
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.user_has_clinic_access(target_clinic_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public.clinics c
      WHERE c.id = target_clinic_id
        AND c.auth_user_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
      FROM public.profiles pr
      WHERE pr.auth_user_id = (SELECT auth.uid())
        AND pr.status = 'active'
        AND pr.role <> 'patient'
        AND (pr.tenant_id = target_clinic_id OR pr.clinic_id = target_clinic_id)
    )
    OR EXISTS (
      SELECT 1
      FROM public.profile_branches pb
      JOIN public.profiles pr ON pr.id = pb.profile_id
      WHERE pr.auth_user_id = (SELECT auth.uid())
        AND pr.status = 'active'
        AND pb.clinic_id = target_clinic_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.profiles pr
      WHERE pr.auth_user_id = (SELECT auth.uid())
        AND pr.status = 'active'
        AND pr.role IN ('app_owner', 'super_admin')
    );
$$;

CREATE OR REPLACE FUNCTION public.claim_document_number(p_tenant_id UUID, p_document_type TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_prefix         TEXT;
  v_padding        INTEGER;
  v_reset_period   TEXT;
  v_include_period BOOLEAN;
  v_period_key     TEXT;
  v_value          BIGINT;
BEGIN
  SELECT "prefix", "padding", "reset_period", "include_period"
    INTO v_prefix, v_padding, v_reset_period, v_include_period
    FROM public."document_sequences"
   WHERE "tenant_id" = p_tenant_id
     AND "document_type" = p_document_type
     AND "deleted_at" IS NULL
   ORDER BY "created_at" DESC
   LIMIT 1;

  IF NOT FOUND THEN
    CASE p_document_type
      WHEN 'patient' THEN
        v_prefix := 'PT-'; v_padding := 5; v_reset_period := 'never'; v_include_period := FALSE;
      WHEN 'booking' THEN
        v_prefix := 'BK-'; v_padding := 5; v_reset_period := 'yearly'; v_include_period := TRUE;
      WHEN 'encounter' THEN
        v_prefix := 'ENC-'; v_padding := 5; v_reset_period := 'yearly'; v_include_period := TRUE;
      WHEN 'invoice' THEN
        v_prefix := 'INV-'; v_padding := 5; v_reset_period := 'never'; v_include_period := FALSE;
      ELSE
        v_prefix := upper(left(p_document_type, 3)) || '-'; v_padding := 5; v_reset_period := 'never'; v_include_period := FALSE;
    END CASE;
  END IF;

  v_period_key := CASE v_reset_period
    WHEN 'yearly'  THEN to_char(now() AT TIME ZONE 'UTC', 'YYYY')
    WHEN 'monthly' THEN to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')
    ELSE ''
  END;

  INSERT INTO public."document_sequences"
      ("tenant_id", "document_type", "prefix", "padding", "reset_period", "include_period", "period_key", "current_value")
  VALUES
      (p_tenant_id, p_document_type, v_prefix, v_padding, v_reset_period, v_include_period, v_period_key, 1)
  ON CONFLICT ("tenant_id", "document_type", "period_key")
  DO UPDATE SET "current_value" = public."document_sequences"."current_value" + 1,
                "updated_at"    = CURRENT_TIMESTAMP
  RETURNING "current_value" INTO v_value;

  RETURN v_prefix
      || CASE WHEN v_include_period AND v_period_key <> '' THEN v_period_key || '-' ELSE '' END
      || lpad(v_value::TEXT, v_padding, '0');
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_patients_assign_number()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_parts TEXT[];
BEGIN
  IF NEW."patient_number" IS NULL OR btrim(NEW."patient_number") = '' THEN
    NEW."patient_number" := public.claim_document_number(NEW."clinic_id", 'patient');
  END IF;

  IF NEW."registered_at" IS NULL THEN
    NEW."registered_at" := COALESCE(NEW."created_at", CURRENT_TIMESTAMP);
  END IF;

  IF (NEW."address" IS NULL OR btrim(NEW."address") = '') THEN
    v_parts := ARRAY_REMOVE(ARRAY[
      NULLIF(btrim(COALESCE(NEW."building_number", '')), ''),
      NULLIF(btrim(COALESCE(NEW."street", '')), ''),
      NULLIF(btrim(COALESCE(NEW."district", '')), ''),
      NULLIF(btrim(COALESCE(NEW."city", '')), ''),
      NULLIF(btrim(COALESCE(NEW."state_governorate", '')), ''),
      NULLIF(btrim(COALESCE(NEW."country", '')), '')
    ], NULL);
    IF array_length(v_parts, 1) > 0 THEN
      NEW."address" := array_to_string(v_parts, ', ');
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_profile_branch_clinic()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NEW.branch_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.clinic_branches cb
      WHERE cb.branch_id = NEW.branch_id
        AND cb.clinic_id = NEW.tenant_id
    ) THEN
      RAISE EXCEPTION 'branch_id % does not belong to tenant %', NEW.branch_id, NEW.tenant_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_profile_branch_row_clinic()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.clinic_branches cb
    WHERE cb.branch_id = NEW.branch_id
      AND cb.clinic_id = NEW.clinic_id
  ) THEN
    RAISE EXCEPTION 'branch_id % does not belong to clinic %', NEW.branch_id, NEW.clinic_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_invoice_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Invoices cannot be deleted once created. Edit the invoice items instead.';
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_invoice_history_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Invoice history records are immutable and cannot be updated or deleted.';
END;
$$;

CREATE OR REPLACE FUNCTION public.seed_tenant_default_rbac(target_tenant_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  super_admin_id UUID;
  owner_id UUID;
  admin_id UUID;
  manager_id UUID;
  doctor_id UUID;
  nurse_id UUID;
  staff_id UUID;
  receptionist_id UUID;
  cashier_id UUID;
  pharmacist_id UUID;
  viewer_id UUID;
BEGIN
  INSERT INTO public."roles" ("id", "tenant_id", "name", "description", "is_system") VALUES
    (gen_random_uuid(), target_tenant_id, 'Super Admin', 'Full system-wide administrative access', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Tenant Owner', 'Owner of the clinic organization', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Administrator', 'Administrative controls over the clinic', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Manager', 'Day-to-day operations and staff manager', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Doctor', 'Medical staff practitioner', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Nurse', 'Clinical nursing staff helper', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Lab Technician', 'Clinical lab technician', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Radiologist', 'Radiological imaging specialist', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Staff', 'Front desk and clinic operations staff', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Receptionist', 'Front desk scheduler and patient clerk', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Cashier', 'Billing cashier handling collections', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Pharmacist', 'Pharmacy and stock dispenser', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Customer Service', 'Help desk operator for patients', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Support', 'IT and technical support agent', TRUE),
    (gen_random_uuid(), target_tenant_id, 'Viewer', 'Read-only viewer of basic summaries', TRUE)
  ON CONFLICT ("tenant_id", "name") DO NOTHING;

  SELECT id INTO super_admin_id  FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Super Admin';
  SELECT id INTO owner_id        FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Tenant Owner';
  SELECT id INTO admin_id        FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Administrator';
  SELECT id INTO manager_id      FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Manager';
  SELECT id INTO doctor_id       FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Doctor';
  SELECT id INTO nurse_id        FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Nurse';
  SELECT id INTO staff_id        FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Staff';
  SELECT id INTO receptionist_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Receptionist';
  SELECT id INTO cashier_id      FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Cashier';
  SELECT id INTO pharmacist_id   FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Pharmacist';
  SELECT id INTO viewer_id       FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Viewer';

  INSERT INTO public."tenant_roles" ("id", "tenant_id", "role_id")
  SELECT gen_random_uuid(), target_tenant_id, id
  FROM public."roles"
  WHERE "tenant_id" = target_tenant_id AND "deleted_at" IS NULL
  ON CONFLICT ("tenant_id", "role_id") DO NOTHING;

  INSERT INTO public."role_hierarchy" ("id", "tenant_id", "parent_role_id", "child_role_id") VALUES
    (gen_random_uuid(), target_tenant_id, super_admin_id, owner_id),
    (gen_random_uuid(), target_tenant_id, owner_id, admin_id),
    (gen_random_uuid(), target_tenant_id, admin_id, manager_id),
    (gen_random_uuid(), target_tenant_id, manager_id, doctor_id),
    (gen_random_uuid(), target_tenant_id, manager_id, staff_id),
    (gen_random_uuid(), target_tenant_id, manager_id, receptionist_id),
    (gen_random_uuid(), target_tenant_id, manager_id, pharmacist_id),
    (gen_random_uuid(), target_tenant_id, manager_id, cashier_id),
    (gen_random_uuid(), target_tenant_id, doctor_id, nurse_id),
    (gen_random_uuid(), target_tenant_id, staff_id, viewer_id),
    (gen_random_uuid(), target_tenant_id, receptionist_id, viewer_id),
    (gen_random_uuid(), target_tenant_id, nurse_id, viewer_id),
    (gen_random_uuid(), target_tenant_id, cashier_id, viewer_id),
    (gen_random_uuid(), target_tenant_id, pharmacist_id, viewer_id)
  ON CONFLICT ("tenant_id", "parent_role_id", "child_role_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, admin_id, id FROM public."permissions"
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, owner_id, id FROM public."permissions"
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, super_admin_id, id FROM public."permissions"
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_clinics_seed_default_rbac()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
  PERFORM public.seed_tenant_default_rbac(NEW.id);
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Restore the 5 `public` business triggers
-- ----------------------------------------------------------------------------

DROP TRIGGER IF EXISTS trg_clinics_seed_default_rbac ON public."clinics";
CREATE TRIGGER trg_clinics_seed_default_rbac
  AFTER INSERT ON public."clinics"
  FOR EACH ROW EXECUTE FUNCTION public.trg_fn_clinics_seed_default_rbac();

DROP TRIGGER IF EXISTS trg_patients_assign_number ON public."patients";
CREATE TRIGGER trg_patients_assign_number
  BEFORE INSERT ON public."patients"
  FOR EACH ROW EXECUTE FUNCTION public.fn_patients_assign_number();

DROP TRIGGER IF EXISTS trg_profiles_branch_clinic ON public."profiles";
CREATE TRIGGER trg_profiles_branch_clinic
  BEFORE INSERT OR UPDATE OF branch_id, tenant_id ON public."profiles"
  FOR EACH ROW EXECUTE FUNCTION public.enforce_profile_branch_clinic();

DROP TRIGGER IF EXISTS trg_prevent_invoice_delete ON public."invoices";
CREATE TRIGGER trg_prevent_invoice_delete
  BEFORE DELETE ON public."invoices"
  FOR EACH ROW EXECUTE FUNCTION public.prevent_invoice_delete();

DROP TRIGGER IF EXISTS trg_prevent_invoice_history_mutation ON public."invoice_history";
CREATE TRIGGER trg_prevent_invoice_history_mutation
  BEFORE UPDATE OR DELETE ON public."invoice_history"
  FOR EACH ROW EXECUTE FUNCTION public.prevent_invoice_history_mutation();

-- ----------------------------------------------------------------------------
-- 3. Restore scoped `public` RLS policies (no USING (true))
-- ----------------------------------------------------------------------------

DROP POLICY IF EXISTS "appointments_tenant_select" ON public."appointments";
CREATE POLICY "appointments_tenant_select" ON public."appointments"
  FOR SELECT TO authenticated
  USING (public.user_has_clinic_access(clinic_id));

DROP POLICY IF EXISTS "document_sequences_clinic_all" ON public."document_sequences";
CREATE POLICY "document_sequences_clinic_all" ON public."document_sequences"
  FOR ALL TO authenticated
  USING (public.user_has_clinic_access(tenant_id))
  WITH CHECK (public.user_has_clinic_access(tenant_id));

DROP POLICY IF EXISTS "patients_clinic_all" ON public."patients";
CREATE POLICY "patients_clinic_all" ON public."patients"
  FOR ALL TO authenticated
  USING (public.user_has_clinic_access(clinic_id))
  WITH CHECK (public.user_has_clinic_access(clinic_id));
