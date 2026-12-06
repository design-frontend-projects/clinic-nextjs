-- ============================================================================
-- Tenant Migration 0002: Move & Harden Tenant RLS, Security Helpers & search_path
-- ============================================================================
-- Rendered per tenant schema by src/lib/provisioning/migration-manifest.ts
-- Placeholders:
--   {{SCHEMA_IDENT}}   -> double-quoted validated identifier ("<name>_clinic_schema")
--   {{SCHEMA_LITERAL}} -> single-quoted validated literal ('<name>_clinic_schema')
--
-- Design:
--   1. Pin immutable search_path on all 9 existing tenant business/trigger functions.
--   2. Create 5 schema-local SECURITY DEFINER RLS helper functions (pinned search_path,
--      InitPlan-cached auth.uid(), strict enum casts to tenant schema enums).
--   3. Replace zero-policy / permissive gaps with hardened least-privilege RLS
--      policies across ALL 61 tables in {{SCHEMA_IDENT}} (TO authenticated, no unconditional true predicates).
--   4. Re-assert RLS enabled on all tables and backend-only privilege lockdown
--      (REVOKE ALL from PUBLIC, anon, authenticated).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Pin search_path on existing tenant business & trigger functions
-- ----------------------------------------------------------------------------

ALTER FUNCTION {{SCHEMA_IDENT}}.set_updated_at()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.claim_document_number(UUID, TEXT)
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.fn_patients_assign_number()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.enforce_profile_branch_clinic()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.enforce_profile_branch_row_clinic()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.prevent_invoice_delete()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.prevent_invoice_history_mutation()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.seed_tenant_default_rbac(UUID)
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

ALTER FUNCTION {{SCHEMA_IDENT}}.trg_fn_clinics_seed_default_rbac()
  SET search_path = {{SCHEMA_IDENT}}, pg_catalog;

-- ----------------------------------------------------------------------------
-- 2. Schema-local SECURITY DEFINER RLS helper functions
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.current_profile_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = {{SCHEMA_IDENT}}, pg_catalog
AS $$
  SELECT pr."id"
  FROM {{SCHEMA_IDENT}}."profiles" pr
  WHERE pr."auth_user_id" = (SELECT auth.uid())
    AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.is_tenant_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = {{SCHEMA_IDENT}}, pg_catalog
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."clinics" c
      WHERE c."auth_user_id" = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."profiles" pr
      WHERE pr."auth_user_id" = (SELECT auth.uid())
        AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
        AND (
          pr."is_owner" = TRUE
          OR pr."role" IN (
            'owner'::{{SCHEMA_IDENT}}."ProfileRole",
            'admin'::{{SCHEMA_IDENT}}."ProfileRole",
            'super_admin'::{{SCHEMA_IDENT}}."ProfileRole",
            'app_owner'::{{SCHEMA_IDENT}}."ProfileRole"
          )
        )
    );
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.is_active_tenant_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = {{SCHEMA_IDENT}}, pg_catalog
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."clinics" c
      WHERE c."auth_user_id" = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."profiles" pr
      WHERE pr."auth_user_id" = (SELECT auth.uid())
        AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
        AND pr."role" <> 'patient'::{{SCHEMA_IDENT}}."ProfileRole"
    );
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.user_has_clinic_access(target_clinic_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = {{SCHEMA_IDENT}}, pg_catalog
AS $$
  SELECT
    CASE
      WHEN target_clinic_id IS NULL THEN FALSE
      ELSE
        EXISTS (
          SELECT 1
          FROM {{SCHEMA_IDENT}}."clinics" c
          WHERE c."id" = target_clinic_id
            AND c."auth_user_id" = (SELECT auth.uid())
        )
        OR EXISTS (
          SELECT 1
          FROM {{SCHEMA_IDENT}}."profiles" pr
          WHERE pr."auth_user_id" = (SELECT auth.uid())
            AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
            AND pr."role" <> 'patient'::{{SCHEMA_IDENT}}."ProfileRole"
            AND (pr."tenant_id" = target_clinic_id OR pr."clinic_id" = target_clinic_id)
        )
        OR EXISTS (
          SELECT 1
          FROM {{SCHEMA_IDENT}}."profile_branches" pb
          JOIN {{SCHEMA_IDENT}}."profiles" pr ON pr."id" = pb."profile_id"
          WHERE pr."auth_user_id" = (SELECT auth.uid())
            AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
            AND pr."role" <> 'patient'::{{SCHEMA_IDENT}}."ProfileRole"
            AND pb."clinic_id" = target_clinic_id
        )
        OR EXISTS (
          SELECT 1
          FROM {{SCHEMA_IDENT}}."profiles" pr
          WHERE pr."auth_user_id" = (SELECT auth.uid())
            AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
            AND pr."role" IN (
              'app_owner'::{{SCHEMA_IDENT}}."ProfileRole",
              'super_admin'::{{SCHEMA_IDENT}}."ProfileRole"
            )
        )
    END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.user_is_patient(target_patient_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = {{SCHEMA_IDENT}}, pg_catalog
AS $$
  SELECT
    CASE
      WHEN target_patient_id IS NULL THEN FALSE
      ELSE
        EXISTS (
          SELECT 1
          FROM {{SCHEMA_IDENT}}."patients" p
          JOIN {{SCHEMA_IDENT}}."profiles" pr ON pr."id" = p."profile_id"
          WHERE p."id" = target_patient_id
            AND p."deleted_at" IS NULL
            AND pr."auth_user_id" = (SELECT auth.uid())
            AND pr."status" = 'active'::{{SCHEMA_IDENT}}."UserStatus"
        )
    END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Hardened Least-Privilege RLS Policies Across All 61 Tenant Tables
-- ----------------------------------------------------------------------------

-- === A. Organization & Identity (5 tables) ===

-- 1. clinics
DROP POLICY IF EXISTS clinics_staff_select ON {{SCHEMA_IDENT}}."clinics";
CREATE POLICY clinics_staff_select
  ON {{SCHEMA_IDENT}}."clinics"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("id"));

DROP POLICY IF EXISTS clinics_admin_all ON {{SCHEMA_IDENT}}."clinics";
CREATE POLICY clinics_admin_all
  ON {{SCHEMA_IDENT}}."clinics"
  FOR ALL
  TO authenticated
  USING ("auth_user_id" = (SELECT auth.uid()) OR {{SCHEMA_IDENT}}.is_tenant_admin())
  WITH CHECK ("auth_user_id" = (SELECT auth.uid()) OR {{SCHEMA_IDENT}}.is_tenant_admin());

-- 2. branches
DROP POLICY IF EXISTS branches_staff_select ON {{SCHEMA_IDENT}}."branches";
CREATE POLICY branches_staff_select
  ON {{SCHEMA_IDENT}}."branches"
  FOR SELECT
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    OR EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."clinic_branches" cb
      WHERE cb."branch_id" = {{SCHEMA_IDENT}}."branches"."id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(cb."clinic_id")
    )
  );

DROP POLICY IF EXISTS branches_admin_all ON {{SCHEMA_IDENT}}."branches";
CREATE POLICY branches_admin_all
  ON {{SCHEMA_IDENT}}."branches"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin())
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin());

-- 3. clinic_branches
DROP POLICY IF EXISTS clinic_branches_staff_select ON {{SCHEMA_IDENT}}."clinic_branches";
CREATE POLICY clinic_branches_staff_select
  ON {{SCHEMA_IDENT}}."clinic_branches"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS clinic_branches_admin_all ON {{SCHEMA_IDENT}}."clinic_branches";
CREATE POLICY clinic_branches_admin_all
  ON {{SCHEMA_IDENT}}."clinic_branches"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 4. profiles
DROP POLICY IF EXISTS profiles_self_select ON {{SCHEMA_IDENT}}."profiles";
CREATE POLICY profiles_self_select
  ON {{SCHEMA_IDENT}}."profiles"
  FOR SELECT
  TO authenticated
  USING ("auth_user_id" = (SELECT auth.uid()));

DROP POLICY IF EXISTS profiles_self_update ON {{SCHEMA_IDENT}}."profiles";
CREATE POLICY profiles_self_update
  ON {{SCHEMA_IDENT}}."profiles"
  FOR UPDATE
  TO authenticated
  USING ("auth_user_id" = (SELECT auth.uid()))
  WITH CHECK ("auth_user_id" = (SELECT auth.uid()));

DROP POLICY IF EXISTS profiles_staff_select ON {{SCHEMA_IDENT}}."profiles";
CREATE POLICY profiles_staff_select
  ON {{SCHEMA_IDENT}}."profiles"
  FOR SELECT
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id")
    OR {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    OR EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."profile_branches" pb
      WHERE pb."profile_id" = {{SCHEMA_IDENT}}."profiles"."id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(pb."clinic_id")
    )
  );

DROP POLICY IF EXISTS profiles_admin_all ON {{SCHEMA_IDENT}}."profiles";
CREATE POLICY profiles_admin_all
  ON {{SCHEMA_IDENT}}."profiles"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin())
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin());

-- 5. profile_branches
DROP POLICY IF EXISTS profile_branches_self_select ON {{SCHEMA_IDENT}}."profile_branches";
CREATE POLICY profile_branches_self_select
  ON {{SCHEMA_IDENT}}."profile_branches"
  FOR SELECT
  TO authenticated
  USING ("profile_id" = {{SCHEMA_IDENT}}.current_profile_id());

DROP POLICY IF EXISTS profile_branches_staff_select ON {{SCHEMA_IDENT}}."profile_branches";
CREATE POLICY profile_branches_staff_select
  ON {{SCHEMA_IDENT}}."profile_branches"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS profile_branches_admin_all ON {{SCHEMA_IDENT}}."profile_branches";
CREATE POLICY profile_branches_admin_all
  ON {{SCHEMA_IDENT}}."profile_branches"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- === B. Doctor & Tenant Configuration (2 tables) ===

-- 6. doctor_specialties
DROP POLICY IF EXISTS doctor_specialties_staff_select ON {{SCHEMA_IDENT}}."doctor_specialties";
CREATE POLICY doctor_specialties_staff_select
  ON {{SCHEMA_IDENT}}."doctor_specialties"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_active_tenant_staff());

DROP POLICY IF EXISTS doctor_specialties_manage_all ON {{SCHEMA_IDENT}}."doctor_specialties";
CREATE POLICY doctor_specialties_manage_all
  ON {{SCHEMA_IDENT}}."doctor_specialties"
  FOR ALL
  TO authenticated
  USING (
    "profile_id" = {{SCHEMA_IDENT}}.current_profile_id()
    OR {{SCHEMA_IDENT}}.is_tenant_admin()
  )
  WITH CHECK (
    "profile_id" = {{SCHEMA_IDENT}}.current_profile_id()
    OR {{SCHEMA_IDENT}}.is_tenant_admin()
  );

-- 7. tenant_configuration
DROP POLICY IF EXISTS tenant_configuration_staff_select ON {{SCHEMA_IDENT}}."tenant_configuration";
CREATE POLICY tenant_configuration_staff_select
  ON {{SCHEMA_IDENT}}."tenant_configuration"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_active_tenant_staff());

DROP POLICY IF EXISTS tenant_configuration_admin_all ON {{SCHEMA_IDENT}}."tenant_configuration";
CREATE POLICY tenant_configuration_admin_all
  ON {{SCHEMA_IDENT}}."tenant_configuration"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin())
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin());

-- === C. Patients & Clinical Records (15 tables) ===

-- 8. patients
DROP POLICY IF EXISTS patients_clinic_all ON {{SCHEMA_IDENT}}."patients";
CREATE POLICY patients_clinic_all
  ON {{SCHEMA_IDENT}}."patients"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS patients_self_select ON {{SCHEMA_IDENT}}."patients";
CREATE POLICY patients_self_select
  ON {{SCHEMA_IDENT}}."patients"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND "profile_id" = {{SCHEMA_IDENT}}.current_profile_id()
  );

-- 9. patient_allergies
DROP POLICY IF EXISTS patient_allergies_clinic_all ON {{SCHEMA_IDENT}}."patient_allergies";
CREATE POLICY patient_allergies_clinic_all
  ON {{SCHEMA_IDENT}}."patient_allergies"
  FOR ALL
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_allergies"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_allergies"."clinic_id"
    )
  )
  WITH CHECK (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_allergies"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_allergies"."clinic_id"
    )
  );

DROP POLICY IF EXISTS patient_allergies_self_select ON {{SCHEMA_IDENT}}."patient_allergies";
CREATE POLICY patient_allergies_self_select
  ON {{SCHEMA_IDENT}}."patient_allergies"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 10. patient_conditions
DROP POLICY IF EXISTS patient_conditions_clinic_all ON {{SCHEMA_IDENT}}."patient_conditions";
CREATE POLICY patient_conditions_clinic_all
  ON {{SCHEMA_IDENT}}."patient_conditions"
  FOR ALL
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_conditions"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_conditions"."clinic_id"
    )
  )
  WITH CHECK (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_conditions"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_conditions"."clinic_id"
    )
  );

DROP POLICY IF EXISTS patient_conditions_self_select ON {{SCHEMA_IDENT}}."patient_conditions";
CREATE POLICY patient_conditions_self_select
  ON {{SCHEMA_IDENT}}."patient_conditions"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 11. patient_guardians
DROP POLICY IF EXISTS patient_guardians_clinic_all ON {{SCHEMA_IDENT}}."patient_guardians";
CREATE POLICY patient_guardians_clinic_all
  ON {{SCHEMA_IDENT}}."patient_guardians"
  FOR ALL
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_guardians"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_guardians"."clinic_id"
    )
  )
  WITH CHECK (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_guardians"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_guardians"."clinic_id"
    )
  );

DROP POLICY IF EXISTS patient_guardians_self_select ON {{SCHEMA_IDENT}}."patient_guardians";
CREATE POLICY patient_guardians_self_select
  ON {{SCHEMA_IDENT}}."patient_guardians"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 12. patient_insurances
DROP POLICY IF EXISTS patient_insurances_clinic_all ON {{SCHEMA_IDENT}}."patient_insurances";
CREATE POLICY patient_insurances_clinic_all
  ON {{SCHEMA_IDENT}}."patient_insurances"
  FOR ALL
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_insurances"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_insurances"."clinic_id"
    )
  )
  WITH CHECK (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_insurances"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_insurances"."clinic_id"
    )
  );

DROP POLICY IF EXISTS patient_insurances_self_select ON {{SCHEMA_IDENT}}."patient_insurances";
CREATE POLICY patient_insurances_self_select
  ON {{SCHEMA_IDENT}}."patient_insurances"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 13. patient_body_charts
DROP POLICY IF EXISTS patient_body_charts_clinic_all ON {{SCHEMA_IDENT}}."patient_body_charts";
CREATE POLICY patient_body_charts_clinic_all
  ON {{SCHEMA_IDENT}}."patient_body_charts"
  FOR ALL
  TO authenticated
  USING (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_body_charts"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_body_charts"."clinic_id"
    )
  )
  WITH CHECK (
    {{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id")
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."patient_body_charts"."patient_id"
        AND p."clinic_id" = {{SCHEMA_IDENT}}."patient_body_charts"."clinic_id"
    )
  );

DROP POLICY IF EXISTS patient_body_charts_self_select ON {{SCHEMA_IDENT}}."patient_body_charts";
CREATE POLICY patient_body_charts_self_select
  ON {{SCHEMA_IDENT}}."patient_body_charts"
  FOR SELECT
  TO authenticated
  USING (
    "share_with_patient" = TRUE
    AND "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 14. appointments
DROP POLICY IF EXISTS appointments_clinic_all ON {{SCHEMA_IDENT}}."appointments";
CREATE POLICY appointments_clinic_all
  ON {{SCHEMA_IDENT}}."appointments"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS appointments_self_select ON {{SCHEMA_IDENT}}."appointments";
CREATE POLICY appointments_self_select
  ON {{SCHEMA_IDENT}}."appointments"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 15. appointment_reviews
DROP POLICY IF EXISTS appointment_reviews_clinic_all ON {{SCHEMA_IDENT}}."appointment_reviews";
CREATE POLICY appointment_reviews_clinic_all
  ON {{SCHEMA_IDENT}}."appointment_reviews"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS appointment_reviews_self_select ON {{SCHEMA_IDENT}}."appointment_reviews";
CREATE POLICY appointment_reviews_self_select
  ON {{SCHEMA_IDENT}}."appointment_reviews"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_is_patient("patient_id"));

DROP POLICY IF EXISTS appointment_reviews_self_insert ON {{SCHEMA_IDENT}}."appointment_reviews";
CREATE POLICY appointment_reviews_self_insert
  ON {{SCHEMA_IDENT}}."appointment_reviews"
  FOR INSERT
  TO authenticated
  WITH CHECK ({{SCHEMA_IDENT}}.user_is_patient("patient_id"));

DROP POLICY IF EXISTS appointment_reviews_self_update ON {{SCHEMA_IDENT}}."appointment_reviews";
CREATE POLICY appointment_reviews_self_update
  ON {{SCHEMA_IDENT}}."appointment_reviews"
  FOR UPDATE
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_is_patient("patient_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_is_patient("patient_id"));

-- 16. encounters
DROP POLICY IF EXISTS encounters_clinic_all ON {{SCHEMA_IDENT}}."encounters";
CREATE POLICY encounters_clinic_all
  ON {{SCHEMA_IDENT}}."encounters"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS encounters_self_select ON {{SCHEMA_IDENT}}."encounters";
CREATE POLICY encounters_self_select
  ON {{SCHEMA_IDENT}}."encounters"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 17. medical_records
DROP POLICY IF EXISTS medical_records_clinic_all ON {{SCHEMA_IDENT}}."medical_records";
CREATE POLICY medical_records_clinic_all
  ON {{SCHEMA_IDENT}}."medical_records"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS medical_records_self_select ON {{SCHEMA_IDENT}}."medical_records";
CREATE POLICY medical_records_self_select
  ON {{SCHEMA_IDENT}}."medical_records"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 18. medical_files
DROP POLICY IF EXISTS medical_files_clinic_all ON {{SCHEMA_IDENT}}."medical_files";
CREATE POLICY medical_files_clinic_all
  ON {{SCHEMA_IDENT}}."medical_files"
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."medical_files"."patient_id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(p."clinic_id")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."patients" p
      WHERE p."id" = {{SCHEMA_IDENT}}."medical_files"."patient_id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(p."clinic_id")
    )
  );

DROP POLICY IF EXISTS medical_files_self_select ON {{SCHEMA_IDENT}}."medical_files";
CREATE POLICY medical_files_self_select
  ON {{SCHEMA_IDENT}}."medical_files"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_is_patient("patient_id"));

-- 19. prescriptions
DROP POLICY IF EXISTS prescriptions_clinic_all ON {{SCHEMA_IDENT}}."prescriptions";
CREATE POLICY prescriptions_clinic_all
  ON {{SCHEMA_IDENT}}."prescriptions"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS prescriptions_self_select ON {{SCHEMA_IDENT}}."prescriptions";
CREATE POLICY prescriptions_self_select
  ON {{SCHEMA_IDENT}}."prescriptions"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 20. prescription_items
DROP POLICY IF EXISTS prescription_items_clinic_all ON {{SCHEMA_IDENT}}."prescription_items";
CREATE POLICY prescription_items_clinic_all
  ON {{SCHEMA_IDENT}}."prescription_items"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS prescription_items_self_select ON {{SCHEMA_IDENT}}."prescription_items";
CREATE POLICY prescription_items_self_select
  ON {{SCHEMA_IDENT}}."prescription_items"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."prescriptions" pr
      WHERE pr."id" = {{SCHEMA_IDENT}}."prescription_items"."prescription_id"
        AND pr."deleted_at" IS NULL
        AND {{SCHEMA_IDENT}}.user_is_patient(pr."patient_id")
    )
  );

-- 21. lab_orders
DROP POLICY IF EXISTS lab_orders_clinic_all ON {{SCHEMA_IDENT}}."lab_orders";
CREATE POLICY lab_orders_clinic_all
  ON {{SCHEMA_IDENT}}."lab_orders"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS lab_orders_self_select ON {{SCHEMA_IDENT}}."lab_orders";
CREATE POLICY lab_orders_self_select
  ON {{SCHEMA_IDENT}}."lab_orders"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 22. lab_results
DROP POLICY IF EXISTS lab_results_clinic_all ON {{SCHEMA_IDENT}}."lab_results";
CREATE POLICY lab_results_clinic_all
  ON {{SCHEMA_IDENT}}."lab_results"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS lab_results_self_select ON {{SCHEMA_IDENT}}."lab_results";
CREATE POLICY lab_results_self_select
  ON {{SCHEMA_IDENT}}."lab_results"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."lab_orders" lo
      WHERE lo."id" = {{SCHEMA_IDENT}}."lab_results"."lab_order_id"
        AND lo."deleted_at" IS NULL
        AND {{SCHEMA_IDENT}}.user_is_patient(lo."patient_id")
    )
  );

-- === D. Billing, Insurance & Attachments (8 tables) ===

-- 23. billing_catalog_items
DROP POLICY IF EXISTS billing_catalog_items_clinic_all ON {{SCHEMA_IDENT}}."billing_catalog_items";
CREATE POLICY billing_catalog_items_clinic_all
  ON {{SCHEMA_IDENT}}."billing_catalog_items"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 24. insurance_providers
DROP POLICY IF EXISTS insurance_providers_clinic_all ON {{SCHEMA_IDENT}}."insurance_providers";
CREATE POLICY insurance_providers_clinic_all
  ON {{SCHEMA_IDENT}}."insurance_providers"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 25. invoices (no DELETE policy; reinforced by trg_prevent_invoice_delete)
DROP POLICY IF EXISTS invoices_clinic_select ON {{SCHEMA_IDENT}}."invoices";
CREATE POLICY invoices_clinic_select
  ON {{SCHEMA_IDENT}}."invoices"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS invoices_clinic_insert ON {{SCHEMA_IDENT}}."invoices";
CREATE POLICY invoices_clinic_insert
  ON {{SCHEMA_IDENT}}."invoices"
  FOR INSERT
  TO authenticated
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS invoices_clinic_update ON {{SCHEMA_IDENT}}."invoices";
CREATE POLICY invoices_clinic_update
  ON {{SCHEMA_IDENT}}."invoices"
  FOR UPDATE
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS invoices_self_select ON {{SCHEMA_IDENT}}."invoices";
CREATE POLICY invoices_self_select
  ON {{SCHEMA_IDENT}}."invoices"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 26. invoice_items
DROP POLICY IF EXISTS invoice_items_clinic_all ON {{SCHEMA_IDENT}}."invoice_items";
CREATE POLICY invoice_items_clinic_all
  ON {{SCHEMA_IDENT}}."invoice_items"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS invoice_items_self_select ON {{SCHEMA_IDENT}}."invoice_items";
CREATE POLICY invoice_items_self_select
  ON {{SCHEMA_IDENT}}."invoice_items"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."invoices" inv
      WHERE inv."id" = {{SCHEMA_IDENT}}."invoice_items"."invoice_id"
        AND inv."deleted_at" IS NULL
        AND {{SCHEMA_IDENT}}.user_is_patient(inv."patient_id")
    )
  );

-- 27. payments
DROP POLICY IF EXISTS payments_clinic_all ON {{SCHEMA_IDENT}}."payments";
CREATE POLICY payments_clinic_all
  ON {{SCHEMA_IDENT}}."payments"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS payments_self_select ON {{SCHEMA_IDENT}}."payments";
CREATE POLICY payments_self_select
  ON {{SCHEMA_IDENT}}."payments"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."invoices" inv
      WHERE inv."id" = {{SCHEMA_IDENT}}."payments"."invoice_id"
        AND inv."deleted_at" IS NULL
        AND {{SCHEMA_IDENT}}.user_is_patient(inv."patient_id")
    )
  );

-- 28. invoice_history (append-only; reinforced by trg_prevent_invoice_history_mutation)
DROP POLICY IF EXISTS invoice_history_clinic_select ON {{SCHEMA_IDENT}}."invoice_history";
CREATE POLICY invoice_history_clinic_select
  ON {{SCHEMA_IDENT}}."invoice_history"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS invoice_history_clinic_insert ON {{SCHEMA_IDENT}}."invoice_history";
CREATE POLICY invoice_history_clinic_insert
  ON {{SCHEMA_IDENT}}."invoice_history"
  FOR INSERT
  TO authenticated
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 29. insurance_claims
DROP POLICY IF EXISTS insurance_claims_clinic_all ON {{SCHEMA_IDENT}}."insurance_claims";
CREATE POLICY insurance_claims_clinic_all
  ON {{SCHEMA_IDENT}}."insurance_claims"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS insurance_claims_self_select ON {{SCHEMA_IDENT}}."insurance_claims";
CREATE POLICY insurance_claims_self_select
  ON {{SCHEMA_IDENT}}."insurance_claims"
  FOR SELECT
  TO authenticated
  USING (
    "patient_id" IS NOT NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- 30. file_storage
DROP POLICY IF EXISTS file_storage_clinic_all ON {{SCHEMA_IDENT}}."file_storage";
CREATE POLICY file_storage_clinic_all
  ON {{SCHEMA_IDENT}}."file_storage"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS file_storage_self_select ON {{SCHEMA_IDENT}}."file_storage";
CREATE POLICY file_storage_self_select
  ON {{SCHEMA_IDENT}}."file_storage"
  FOR SELECT
  TO authenticated
  USING (
    "patient_id" IS NOT NULL
    AND {{SCHEMA_IDENT}}.user_is_patient("patient_id")
  );

-- === E. Pharmacy & Inventory (13 tables) ===

-- 31. medications
DROP POLICY IF EXISTS medications_clinic_all ON {{SCHEMA_IDENT}}."medications";
CREATE POLICY medications_clinic_all
  ON {{SCHEMA_IDENT}}."medications"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 32. medication_batches
DROP POLICY IF EXISTS medication_batches_clinic_all ON {{SCHEMA_IDENT}}."medication_batches";
CREATE POLICY medication_batches_clinic_all
  ON {{SCHEMA_IDENT}}."medication_batches"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 33. pharmacy_inventory
DROP POLICY IF EXISTS pharmacy_inventory_clinic_all ON {{SCHEMA_IDENT}}."pharmacy_inventory";
CREATE POLICY pharmacy_inventory_clinic_all
  ON {{SCHEMA_IDENT}}."pharmacy_inventory"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 34. pharmacy_sales
DROP POLICY IF EXISTS pharmacy_sales_clinic_all ON {{SCHEMA_IDENT}}."pharmacy_sales";
CREATE POLICY pharmacy_sales_clinic_all
  ON {{SCHEMA_IDENT}}."pharmacy_sales"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 35. pharmacy_sale_items
DROP POLICY IF EXISTS pharmacy_sale_items_clinic_all ON {{SCHEMA_IDENT}}."pharmacy_sale_items";
CREATE POLICY pharmacy_sale_items_clinic_all
  ON {{SCHEMA_IDENT}}."pharmacy_sale_items"
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."pharmacy_sales" ps
      WHERE ps."id" = {{SCHEMA_IDENT}}."pharmacy_sale_items"."sale_id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(ps."clinic_id")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."pharmacy_sales" ps
      WHERE ps."id" = {{SCHEMA_IDENT}}."pharmacy_sale_items"."sale_id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(ps."clinic_id")
    )
  );

-- 36. prescription_dispenses
DROP POLICY IF EXISTS prescription_dispenses_clinic_all ON {{SCHEMA_IDENT}}."prescription_dispenses";
CREATE POLICY prescription_dispenses_clinic_all
  ON {{SCHEMA_IDENT}}."prescription_dispenses"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 37. prescription_dispense_items
DROP POLICY IF EXISTS prescription_dispense_items_clinic_all ON {{SCHEMA_IDENT}}."prescription_dispense_items";
CREATE POLICY prescription_dispense_items_clinic_all
  ON {{SCHEMA_IDENT}}."prescription_dispense_items"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 38. suppliers
DROP POLICY IF EXISTS suppliers_clinic_all ON {{SCHEMA_IDENT}}."suppliers";
CREATE POLICY suppliers_clinic_all
  ON {{SCHEMA_IDENT}}."suppliers"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 39. purchase_orders
DROP POLICY IF EXISTS purchase_orders_clinic_all ON {{SCHEMA_IDENT}}."purchase_orders";
CREATE POLICY purchase_orders_clinic_all
  ON {{SCHEMA_IDENT}}."purchase_orders"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 40. purchase_order_items
DROP POLICY IF EXISTS purchase_order_items_clinic_all ON {{SCHEMA_IDENT}}."purchase_order_items";
CREATE POLICY purchase_order_items_clinic_all
  ON {{SCHEMA_IDENT}}."purchase_order_items"
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."purchase_orders" po
      WHERE po."id" = {{SCHEMA_IDENT}}."purchase_order_items"."purchase_order_id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(po."clinic_id")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."purchase_orders" po
      WHERE po."id" = {{SCHEMA_IDENT}}."purchase_order_items"."purchase_order_id"
        AND {{SCHEMA_IDENT}}.user_has_clinic_access(po."clinic_id")
    )
  );

-- 41. stock_movements
DROP POLICY IF EXISTS stock_movements_clinic_all ON {{SCHEMA_IDENT}}."stock_movements";
CREATE POLICY stock_movements_clinic_all
  ON {{SCHEMA_IDENT}}."stock_movements"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("clinic_id"));

-- 42. stock_transfers
DROP POLICY IF EXISTS stock_transfers_clinic_all ON {{SCHEMA_IDENT}}."stock_transfers";
CREATE POLICY stock_transfers_clinic_all
  ON {{SCHEMA_IDENT}}."stock_transfers"
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."branches" b
      WHERE b."id" IN (
        {{SCHEMA_IDENT}}."stock_transfers"."from_branch_id",
        {{SCHEMA_IDENT}}."stock_transfers"."to_branch_id"
      )
        AND (
          {{SCHEMA_IDENT}}.user_has_clinic_access(b."clinic_id")
          OR EXISTS (
            SELECT 1
            FROM {{SCHEMA_IDENT}}."clinic_branches" cb
            WHERE cb."branch_id" = b."id"
              AND {{SCHEMA_IDENT}}.user_has_clinic_access(cb."clinic_id")
          )
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."branches" b
      WHERE b."id" IN (
        {{SCHEMA_IDENT}}."stock_transfers"."from_branch_id",
        {{SCHEMA_IDENT}}."stock_transfers"."to_branch_id"
      )
        AND (
          {{SCHEMA_IDENT}}.user_has_clinic_access(b."clinic_id")
          OR EXISTS (
            SELECT 1
            FROM {{SCHEMA_IDENT}}."clinic_branches" cb
            WHERE cb."branch_id" = b."id"
              AND {{SCHEMA_IDENT}}.user_has_clinic_access(cb."clinic_id")
          )
        )
    )
  );

-- 43. stock_transfer_items
DROP POLICY IF EXISTS stock_transfer_items_clinic_all ON {{SCHEMA_IDENT}}."stock_transfer_items";
CREATE POLICY stock_transfer_items_clinic_all
  ON {{SCHEMA_IDENT}}."stock_transfer_items"
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."stock_transfers" st
      JOIN {{SCHEMA_IDENT}}."branches" b
        ON b."id" IN (st."from_branch_id", st."to_branch_id")
      WHERE st."id" = {{SCHEMA_IDENT}}."stock_transfer_items"."transfer_id"
        AND (
          {{SCHEMA_IDENT}}.user_has_clinic_access(b."clinic_id")
          OR EXISTS (
            SELECT 1
            FROM {{SCHEMA_IDENT}}."clinic_branches" cb
            WHERE cb."branch_id" = b."id"
              AND {{SCHEMA_IDENT}}.user_has_clinic_access(cb."clinic_id")
          )
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM {{SCHEMA_IDENT}}."stock_transfers" st
      JOIN {{SCHEMA_IDENT}}."branches" b
        ON b."id" IN (st."from_branch_id", st."to_branch_id")
      WHERE st."id" = {{SCHEMA_IDENT}}."stock_transfer_items"."transfer_id"
        AND (
          {{SCHEMA_IDENT}}.user_has_clinic_access(b."clinic_id")
          OR EXISTS (
            SELECT 1
            FROM {{SCHEMA_IDENT}}."clinic_branches" cb
            WHERE cb."branch_id" = b."id"
              AND {{SCHEMA_IDENT}}.user_has_clinic_access(cb."clinic_id")
          )
        )
    )
  );

-- === F. Tenant RBAC (12 tables) ===

-- 44. permission_categories
DROP POLICY IF EXISTS permission_categories_staff_select ON {{SCHEMA_IDENT}}."permission_categories";
CREATE POLICY permission_categories_staff_select
  ON {{SCHEMA_IDENT}}."permission_categories"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS permission_categories_admin_all ON {{SCHEMA_IDENT}}."permission_categories";
CREATE POLICY permission_categories_admin_all
  ON {{SCHEMA_IDENT}}."permission_categories"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 45. permission_groups
DROP POLICY IF EXISTS permission_groups_staff_select ON {{SCHEMA_IDENT}}."permission_groups";
CREATE POLICY permission_groups_staff_select
  ON {{SCHEMA_IDENT}}."permission_groups"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS permission_groups_admin_all ON {{SCHEMA_IDENT}}."permission_groups";
CREATE POLICY permission_groups_admin_all
  ON {{SCHEMA_IDENT}}."permission_groups"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 46. permissions
DROP POLICY IF EXISTS permissions_staff_select ON {{SCHEMA_IDENT}}."permissions";
CREATE POLICY permissions_staff_select
  ON {{SCHEMA_IDENT}}."permissions"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS permissions_admin_all ON {{SCHEMA_IDENT}}."permissions";
CREATE POLICY permissions_admin_all
  ON {{SCHEMA_IDENT}}."permissions"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 47. roles
DROP POLICY IF EXISTS roles_staff_select ON {{SCHEMA_IDENT}}."roles";
CREATE POLICY roles_staff_select
  ON {{SCHEMA_IDENT}}."roles"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS roles_admin_all ON {{SCHEMA_IDENT}}."roles";
CREATE POLICY roles_admin_all
  ON {{SCHEMA_IDENT}}."roles"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 48. role_hierarchy
DROP POLICY IF EXISTS role_hierarchy_staff_select ON {{SCHEMA_IDENT}}."role_hierarchy";
CREATE POLICY role_hierarchy_staff_select
  ON {{SCHEMA_IDENT}}."role_hierarchy"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS role_hierarchy_admin_all ON {{SCHEMA_IDENT}}."role_hierarchy";
CREATE POLICY role_hierarchy_admin_all
  ON {{SCHEMA_IDENT}}."role_hierarchy"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 49. role_groups
DROP POLICY IF EXISTS role_groups_staff_select ON {{SCHEMA_IDENT}}."role_groups";
CREATE POLICY role_groups_staff_select
  ON {{SCHEMA_IDENT}}."role_groups"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS role_groups_admin_all ON {{SCHEMA_IDENT}}."role_groups";
CREATE POLICY role_groups_admin_all
  ON {{SCHEMA_IDENT}}."role_groups"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 50. role_group_roles
DROP POLICY IF EXISTS role_group_roles_staff_select ON {{SCHEMA_IDENT}}."role_group_roles";
CREATE POLICY role_group_roles_staff_select
  ON {{SCHEMA_IDENT}}."role_group_roles"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS role_group_roles_admin_all ON {{SCHEMA_IDENT}}."role_group_roles";
CREATE POLICY role_group_roles_admin_all
  ON {{SCHEMA_IDENT}}."role_group_roles"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 51. role_permissions
DROP POLICY IF EXISTS role_permissions_staff_select ON {{SCHEMA_IDENT}}."role_permissions";
CREATE POLICY role_permissions_staff_select
  ON {{SCHEMA_IDENT}}."role_permissions"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS role_permissions_admin_all ON {{SCHEMA_IDENT}}."role_permissions";
CREATE POLICY role_permissions_admin_all
  ON {{SCHEMA_IDENT}}."role_permissions"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 52. tenant_roles
DROP POLICY IF EXISTS tenant_roles_staff_select ON {{SCHEMA_IDENT}}."tenant_roles";
CREATE POLICY tenant_roles_staff_select
  ON {{SCHEMA_IDENT}}."tenant_roles"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS tenant_roles_admin_all ON {{SCHEMA_IDENT}}."tenant_roles";
CREATE POLICY tenant_roles_admin_all
  ON {{SCHEMA_IDENT}}."tenant_roles"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 53. tenant_permissions
DROP POLICY IF EXISTS tenant_permissions_staff_select ON {{SCHEMA_IDENT}}."tenant_permissions";
CREATE POLICY tenant_permissions_staff_select
  ON {{SCHEMA_IDENT}}."tenant_permissions"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS tenant_permissions_admin_all ON {{SCHEMA_IDENT}}."tenant_permissions";
CREATE POLICY tenant_permissions_admin_all
  ON {{SCHEMA_IDENT}}."tenant_permissions"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 54. user_roles
DROP POLICY IF EXISTS user_roles_self_select ON {{SCHEMA_IDENT}}."user_roles";
CREATE POLICY user_roles_self_select
  ON {{SCHEMA_IDENT}}."user_roles"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND "profile_id" = {{SCHEMA_IDENT}}.current_profile_id()
  );

DROP POLICY IF EXISTS user_roles_staff_select ON {{SCHEMA_IDENT}}."user_roles";
CREATE POLICY user_roles_staff_select
  ON {{SCHEMA_IDENT}}."user_roles"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS user_roles_admin_all ON {{SCHEMA_IDENT}}."user_roles";
CREATE POLICY user_roles_admin_all
  ON {{SCHEMA_IDENT}}."user_roles"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 55. user_permissions
DROP POLICY IF EXISTS user_permissions_self_select ON {{SCHEMA_IDENT}}."user_permissions";
CREATE POLICY user_permissions_self_select
  ON {{SCHEMA_IDENT}}."user_permissions"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND "profile_id" = {{SCHEMA_IDENT}}.current_profile_id()
  );

DROP POLICY IF EXISTS user_permissions_staff_select ON {{SCHEMA_IDENT}}."user_permissions";
CREATE POLICY user_permissions_staff_select
  ON {{SCHEMA_IDENT}}."user_permissions"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS user_permissions_admin_all ON {{SCHEMA_IDENT}}."user_permissions";
CREATE POLICY user_permissions_admin_all
  ON {{SCHEMA_IDENT}}."user_permissions"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- === G. Sequences, Messaging & Audit (5 tables) ===

-- 56. document_sequences
DROP POLICY IF EXISTS document_sequences_clinic_all ON {{SCHEMA_IDENT}}."document_sequences";
CREATE POLICY document_sequences_clinic_all
  ON {{SCHEMA_IDENT}}."document_sequences"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 57. whatsapp_templates
DROP POLICY IF EXISTS whatsapp_templates_clinic_all ON {{SCHEMA_IDENT}}."whatsapp_templates";
CREATE POLICY whatsapp_templates_clinic_all
  ON {{SCHEMA_IDENT}}."whatsapp_templates"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 58. whatsapp_messages
DROP POLICY IF EXISTS whatsapp_messages_clinic_all ON {{SCHEMA_IDENT}}."whatsapp_messages";
CREATE POLICY whatsapp_messages_clinic_all
  ON {{SCHEMA_IDENT}}."whatsapp_messages"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- 59. notifications
DROP POLICY IF EXISTS notifications_clinic_all ON {{SCHEMA_IDENT}}."notifications";
CREATE POLICY notifications_clinic_all
  ON {{SCHEMA_IDENT}}."notifications"
  FOR ALL
  TO authenticated
  USING ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"))
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS notifications_self_select ON {{SCHEMA_IDENT}}."notifications";
CREATE POLICY notifications_self_select
  ON {{SCHEMA_IDENT}}."notifications"
  FOR SELECT
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND "recipient_id" = {{SCHEMA_IDENT}}.current_profile_id()
  );

DROP POLICY IF EXISTS notifications_self_update ON {{SCHEMA_IDENT}}."notifications";
CREATE POLICY notifications_self_update
  ON {{SCHEMA_IDENT}}."notifications"
  FOR UPDATE
  TO authenticated
  USING (
    "deleted_at" IS NULL
    AND "recipient_id" = {{SCHEMA_IDENT}}.current_profile_id()
  )
  WITH CHECK (
    "deleted_at" IS NULL
    AND "recipient_id" = {{SCHEMA_IDENT}}.current_profile_id()
  );

-- 60. audit_logs (append-only for staff; admin SELECT only)
DROP POLICY IF EXISTS audit_logs_clinic_insert ON {{SCHEMA_IDENT}}."audit_logs";
CREATE POLICY audit_logs_clinic_insert
  ON {{SCHEMA_IDENT}}."audit_logs"
  FOR INSERT
  TO authenticated
  WITH CHECK ({{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

DROP POLICY IF EXISTS audit_logs_admin_select ON {{SCHEMA_IDENT}}."audit_logs";
CREATE POLICY audit_logs_admin_select
  ON {{SCHEMA_IDENT}}."audit_logs"
  FOR SELECT
  TO authenticated
  USING ({{SCHEMA_IDENT}}.is_tenant_admin() AND {{SCHEMA_IDENT}}.user_has_clinic_access("tenant_id"));

-- === H. Internal Migration Ledger (1 table) ===

-- 61. schema_migrations (strictly deny all authenticated access)
DROP POLICY IF EXISTS schema_migrations_deny_all ON {{SCHEMA_IDENT}}."schema_migrations";
CREATE POLICY schema_migrations_deny_all
  ON {{SCHEMA_IDENT}}."schema_migrations"
  FOR ALL
  TO authenticated
  USING (FALSE)
  WITH CHECK (FALSE);

-- ----------------------------------------------------------------------------
-- 4. Re-Assert Defense-in-Depth RLS & Strict Backend-Only Lockdown
-- ----------------------------------------------------------------------------

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = {{SCHEMA_LITERAL}}
  LOOP
    EXECUTE format('ALTER TABLE {{SCHEMA_IDENT}}.%I ENABLE ROW LEVEL SECURITY;', r.tablename);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA {{SCHEMA_IDENT}} FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA {{SCHEMA_IDENT}} FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA {{SCHEMA_IDENT}} FROM PUBLIC, anon, authenticated;
