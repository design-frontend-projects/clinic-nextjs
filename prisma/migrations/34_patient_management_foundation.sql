-- 34_patient_management_foundation.sql
-- Phase 1: Patient Management Foundation
--   1. Enable pg_trgm for fast patient search
--   2. Re-introduce standalone document_sequences + atomic public.claim_document_number()
--   3. Extend patients with patient_number, demographics, structured address,
--      emergency contact, status/archival metadata, constraints, indexes, and trigger
--   4. Create patient_allergies, patient_conditions, patient_guardians with composite FKs
--   5. Create public.user_has_clinic_access() + RLS policies for patients & child tables
--   6. Idempotently seed patients.* and branches.access_all permissions + role grants
--
-- ROLLBACK NOTES:
--   DROP POLICY IF EXISTS ... on patient_guardians, patient_conditions, patient_allergies, patients, document_sequences;
--   DROP TABLE IF EXISTS public.patient_guardians, public.patient_conditions, public.patient_allergies CASCADE;
--   DROP TRIGGER IF EXISTS trg_patients_assign_number ON public.patients;
--   DROP FUNCTION IF EXISTS public.fn_patients_assign_number(), public.claim_document_number(UUID, TEXT), public.user_has_clinic_access(UUID);
--   (Additive columns on public.patients can be left or dropped if unused.)

-- ---------------------------------------------------------------------------
-- 1. Extensions
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- 2. Clinic Access Helper (Security Definer for RLS)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.user_has_clinic_access(target_clinic_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT
    EXISTS (
      SELECT 1
      FROM public.clinics c
      WHERE c.id = target_clinic_id
        AND c.auth_user_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.profiles pr
      WHERE pr.auth_user_id = auth.uid()
        AND pr.status = 'active'
        AND pr.role <> 'patient'
        AND (pr.tenant_id = target_clinic_id OR pr.clinic_id = target_clinic_id)
    )
    OR EXISTS (
      SELECT 1
      FROM public.profile_branches pb
      JOIN public.profiles pr ON pr.id = pb.profile_id
      WHERE pr.auth_user_id = auth.uid()
        AND pr.status = 'active'
        AND pb.clinic_id = target_clinic_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.profiles pr
      WHERE pr.auth_user_id = auth.uid()
        AND pr.status = 'active'
        AND pr.role IN ('app_owner', 'super_admin')
    );
$$;

-- ---------------------------------------------------------------------------
-- 3. Standalone document_sequences & atomic claim_document_number
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public."document_sequences" (
    "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id"      UUID NOT NULL REFERENCES public."clinics"("id") ON DELETE CASCADE,
    "document_type"  TEXT NOT NULL,
    "prefix"         TEXT NOT NULL DEFAULT '',
    "padding"        INTEGER NOT NULL DEFAULT 5 CHECK ("padding" BETWEEN 1 AND 12),
    "reset_period"   TEXT NOT NULL DEFAULT 'never' CHECK ("reset_period" IN ('never','yearly','monthly')),
    "period_key"     TEXT NOT NULL DEFAULT '',
    "include_period" BOOLEAN NOT NULL DEFAULT TRUE,
    "current_value"  BIGINT NOT NULL DEFAULT 0,
    "is_active"      BOOLEAN NOT NULL DEFAULT TRUE,
    "created_at"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at"     TIMESTAMPTZ,
    "created_by"     UUID,
    "updated_by"     UUID,
    CONSTRAINT "document_sequences_tenant_type_period_key" UNIQUE ("tenant_id", "document_type", "period_key")
);

CREATE INDEX IF NOT EXISTS "idx_document_sequences_tenant"
    ON public."document_sequences" ("tenant_id", "document_type");

CREATE OR REPLACE FUNCTION public.claim_document_number(p_tenant_id UUID, p_document_type TEXT)
RETURNS TEXT AS $$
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
        v_prefix := 'PT-';
        v_padding := 5;
        v_reset_period := 'never';
        v_include_period := FALSE;
      WHEN 'booking' THEN
        v_prefix := 'BK-';
        v_padding := 5;
        v_reset_period := 'yearly';
        v_include_period := TRUE;
      WHEN 'encounter' THEN
        v_prefix := 'ENC-';
        v_padding := 5;
        v_reset_period := 'yearly';
        v_include_period := TRUE;
      WHEN 'invoice' THEN
        v_prefix := 'INV-';
        v_padding := 5;
        v_reset_period := 'never';
        v_include_period := FALSE;
      ELSE
        v_prefix := upper(left(p_document_type, 3)) || '-';
        v_padding := 5;
        v_reset_period := 'never';
        v_include_period := FALSE;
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
$$ LANGUAGE plpgsql;

ALTER TABLE public."document_sequences" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_sequences_clinic_all ON public."document_sequences";
CREATE POLICY document_sequences_clinic_all ON public."document_sequences"
    FOR ALL TO authenticated
    USING (public.user_has_clinic_access("tenant_id"))
    WITH CHECK (public.user_has_clinic_access("tenant_id"));

-- ---------------------------------------------------------------------------
-- 4. Extend public.patients
-- ---------------------------------------------------------------------------
ALTER TABLE public."patients"
    ADD COLUMN IF NOT EXISTS "patient_number"                 VARCHAR(32),
    ADD COLUMN IF NOT EXISTS "middle_name"                    TEXT,
    ADD COLUMN IF NOT EXISTS "preferred_name"                 TEXT,
    ADD COLUMN IF NOT EXISTS "national_id"                    VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "nationality"                    VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "marital_status"                 VARCHAR(32),
    ADD COLUMN IF NOT EXISTS "occupation"                     TEXT,
    ADD COLUMN IF NOT EXISTS "blood_type"                     VARCHAR(8),
    ADD COLUMN IF NOT EXISTS "secondary_phone"                TEXT,
    ADD COLUMN IF NOT EXISTS "preferred_contact_method"       VARCHAR(24) DEFAULT 'phone',
    ADD COLUMN IF NOT EXISTS "preferred_language"             VARCHAR(16) DEFAULT 'en',
    ADD COLUMN IF NOT EXISTS "phone_verified"                 BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS "email_verified"                 BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS "country"                        VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "state_governorate"              VARCHAR(128),
    ADD COLUMN IF NOT EXISTS "city"                           VARCHAR(128),
    ADD COLUMN IF NOT EXISTS "district"                       VARCHAR(128),
    ADD COLUMN IF NOT EXISTS "street"                         TEXT,
    ADD COLUMN IF NOT EXISTS "building_number"                VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "apartment_unit"                 VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "postal_code"                    VARCHAR(32),
    ADD COLUMN IF NOT EXISTS "address_notes"                  TEXT,
    ADD COLUMN IF NOT EXISTS "emergency_contact_name"         TEXT,
    ADD COLUMN IF NOT EXISTS "emergency_contact_relationship" VARCHAR(64),
    ADD COLUMN IF NOT EXISTS "emergency_contact_phone"        TEXT,
    ADD COLUMN IF NOT EXISTS "emergency_contact_alt_phone"    TEXT,
    ADD COLUMN IF NOT EXISTS "emergency_contact_notes"        TEXT,
    ADD COLUMN IF NOT EXISTS "status"                         VARCHAR(24) NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS "registration_source"            VARCHAR(32) NOT NULL DEFAULT 'staff',
    ADD COLUMN IF NOT EXISTS "registered_by"                  UUID REFERENCES public."profiles"("id") ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS "registered_at"                  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN IF NOT EXISTS "archived_at"                    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS "archived_by"                    UUID REFERENCES public."profiles"("id") ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS "deceased_at"                    TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'patients_status_check'
  ) THEN
    ALTER TABLE public."patients"
      ADD CONSTRAINT "patients_status_check"
      CHECK ("status" IN ('active', 'inactive', 'archived', 'deceased'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'patients_blood_type_check'
  ) THEN
    ALTER TABLE public."patients"
      ADD CONSTRAINT "patients_blood_type_check"
      CHECK ("blood_type" IS NULL OR "blood_type" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'unknown'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_patients_assign_number()
RETURNS TRIGGER AS $$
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
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_patients_assign_number ON public."patients";
CREATE TRIGGER trg_patients_assign_number
  BEFORE INSERT ON public."patients"
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_patients_assign_number();

-- Backfill existing patient rows without patient_number
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT "id", "clinic_id"
    FROM public."patients"
    WHERE "patient_number" IS NULL OR btrim("patient_number") = ''
    ORDER BY "clinic_id", "created_at", "id"
  LOOP
    UPDATE public."patients"
       SET "patient_number" = public.claim_document_number(r."clinic_id", 'patient')
     WHERE "id" = r."id";
  END LOOP;
END $$;

ALTER TABLE public."patients"
    ALTER COLUMN "patient_number" SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'patients_clinic_id_id_key'
  ) THEN
    ALTER TABLE public."patients"
      ADD CONSTRAINT "patients_clinic_id_id_key" UNIQUE ("clinic_id", "id");
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'patients_clinic_id_patient_number_key'
  ) THEN
    ALTER TABLE public."patients"
      ADD CONSTRAINT "patients_clinic_id_patient_number_key" UNIQUE ("clinic_id", "patient_number");
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "patients_clinic_status_idx"
    ON public."patients" ("clinic_id", "status") WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "patients_clinic_national_id_idx"
    ON public."patients" ("clinic_id", "national_id") WHERE "national_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "patients_clinic_phone_idx"
    ON public."patients" ("clinic_id", "phone");

CREATE INDEX IF NOT EXISTS "patients_clinic_name_idx"
    ON public."patients" ("clinic_id", lower("first_name"), lower("last_name"));

CREATE INDEX IF NOT EXISTS "patients_first_name_trgm_idx"
    ON public."patients" USING gin ("first_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "patients_last_name_trgm_idx"
    ON public."patients" USING gin ("last_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "patients_number_trgm_idx"
    ON public."patients" USING gin ("patient_number" gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- 5. Patient Child Tables: allergies, conditions, guardians
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public."patient_allergies" (
    "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "clinic_id"       UUID NOT NULL REFERENCES public."clinics"("id") ON DELETE CASCADE,
    "patient_id"      UUID NOT NULL,
    "allergen"        TEXT NOT NULL,
    "allergy_type"    VARCHAR(32) NOT NULL DEFAULT 'drug' CHECK ("allergy_type" IN ('drug', 'food', 'environmental', 'biologic', 'other')),
    "severity"        VARCHAR(24) NOT NULL DEFAULT 'moderate' CHECK ("severity" IN ('mild', 'moderate', 'severe', 'life_threatening')),
    "reaction"        TEXT,
    "clinical_status" VARCHAR(24) NOT NULL DEFAULT 'active' CHECK ("clinical_status" IN ('active', 'inactive', 'resolved')),
    "onset_date"      DATE,
    "notes"           TEXT,
    "recorded_by"     UUID REFERENCES public."profiles"("id") ON DELETE SET NULL,
    "created_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at"      TIMESTAMPTZ,
    CONSTRAINT "patient_allergies_clinic_patient_fk"
      FOREIGN KEY ("clinic_id", "patient_id")
      REFERENCES public."patients"("clinic_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "patient_allergies_clinic_patient_idx"
    ON public."patient_allergies" ("clinic_id", "patient_id") WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS public."patient_conditions" (
    "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "clinic_id"           UUID NOT NULL REFERENCES public."clinics"("id") ON DELETE CASCADE,
    "patient_id"          UUID NOT NULL,
    "code"                VARCHAR(32),
    "code_system"         VARCHAR(32) DEFAULT 'ICD-10',
    "name"                TEXT NOT NULL,
    "category"            VARCHAR(32) NOT NULL DEFAULT 'chronic' CHECK ("category" IN ('chronic', 'past_medical', 'surgical', 'family_history', 'social_history', 'other')),
    "clinical_status"     VARCHAR(24) NOT NULL DEFAULT 'active' CHECK ("clinical_status" IN ('active', 'recurrence', 'relapse', 'inactive', 'remission', 'resolved')),
    "verification_status" VARCHAR(24) NOT NULL DEFAULT 'confirmed' CHECK ("verification_status" IN ('unconfirmed', 'provisional', 'differential', 'confirmed', 'refuted')),
    "severity"            VARCHAR(24) CHECK ("severity" IS NULL OR "severity" IN ('mild', 'moderate', 'severe')),
    "onset_date"          DATE,
    "resolved_date"       DATE,
    "notes"               TEXT,
    "recorded_by"         UUID REFERENCES public."profiles"("id") ON DELETE SET NULL,
    "created_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at"          TIMESTAMPTZ,
    CONSTRAINT "patient_conditions_dates_check"
      CHECK ("resolved_date" IS NULL OR "onset_date" IS NULL OR "resolved_date" >= "onset_date"),
    CONSTRAINT "patient_conditions_clinic_patient_fk"
      FOREIGN KEY ("clinic_id", "patient_id")
      REFERENCES public."patients"("clinic_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "patient_conditions_clinic_patient_idx"
    ON public."patient_conditions" ("clinic_id", "patient_id") WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS public."patient_guardians" (
    "id"                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "clinic_id"            UUID NOT NULL REFERENCES public."clinics"("id") ON DELETE CASCADE,
    "patient_id"           UUID NOT NULL,
    "full_name"            TEXT NOT NULL,
    "relationship"         VARCHAR(64) NOT NULL,
    "phone"                TEXT NOT NULL,
    "alt_phone"            TEXT,
    "email"                TEXT,
    "national_id"          VARCHAR(64),
    "is_primary"           BOOLEAN NOT NULL DEFAULT FALSE,
    "is_emergency_contact" BOOLEAN NOT NULL DEFAULT TRUE,
    "is_legal_guardian"    BOOLEAN NOT NULL DEFAULT TRUE,
    "address"              TEXT,
    "notes"                TEXT,
    "recorded_by"          UUID REFERENCES public."profiles"("id") ON DELETE SET NULL,
    "created_at"           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at"           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at"           TIMESTAMPTZ,
    CONSTRAINT "patient_guardians_clinic_patient_fk"
      FOREIGN KEY ("clinic_id", "patient_id")
      REFERENCES public."patients"("clinic_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "patient_guardians_clinic_patient_idx"
    ON public."patient_guardians" ("clinic_id", "patient_id") WHERE "deleted_at" IS NULL;

-- ---------------------------------------------------------------------------
-- 6. RLS Policies for patients & child tables
-- ---------------------------------------------------------------------------
ALTER TABLE public."patients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."patient_allergies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."patient_conditions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."patient_guardians" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS patients_clinic_all ON public."patients";
CREATE POLICY patients_clinic_all ON public."patients"
    FOR ALL TO authenticated
    USING (public.user_has_clinic_access("clinic_id"))
    WITH CHECK (public.user_has_clinic_access("clinic_id"));

DROP POLICY IF EXISTS patients_self_select ON public."patients";
CREATE POLICY patients_self_select ON public."patients"
    FOR SELECT TO authenticated
    USING (
      "deleted_at" IS NULL
      AND "profile_id" IN (
        SELECT pr.id FROM public."profiles" pr WHERE pr.auth_user_id = auth.uid()
      )
    );

DROP POLICY IF EXISTS patient_allergies_clinic_all ON public."patient_allergies";
CREATE POLICY patient_allergies_clinic_all ON public."patient_allergies"
    FOR ALL TO authenticated
    USING (
      public.user_has_clinic_access("clinic_id")
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        WHERE p.id = "patient_allergies"."patient_id"
          AND p.clinic_id = "patient_allergies"."clinic_id"
      )
    )
    WITH CHECK (
      public.user_has_clinic_access("clinic_id")
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        WHERE p.id = "patient_allergies"."patient_id"
          AND p.clinic_id = "patient_allergies"."clinic_id"
      )
    );

DROP POLICY IF EXISTS patient_allergies_self_select ON public."patient_allergies";
CREATE POLICY patient_allergies_self_select ON public."patient_allergies"
    FOR SELECT TO authenticated
    USING (
      "deleted_at" IS NULL
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        JOIN public."profiles" pr ON pr.id = p.profile_id
        WHERE p.id = "patient_allergies"."patient_id"
          AND p.clinic_id = "patient_allergies"."clinic_id"
          AND pr.auth_user_id = auth.uid()
      )
    );

DROP POLICY IF EXISTS patient_conditions_clinic_all ON public."patient_conditions";
CREATE POLICY patient_conditions_clinic_all ON public."patient_conditions"
    FOR ALL TO authenticated
    USING (
      public.user_has_clinic_access("clinic_id")
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        WHERE p.id = "patient_conditions"."patient_id"
          AND p.clinic_id = "patient_conditions"."clinic_id"
      )
    )
    WITH CHECK (
      public.user_has_clinic_access("clinic_id")
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        WHERE p.id = "patient_conditions"."patient_id"
          AND p.clinic_id = "patient_conditions"."clinic_id"
      )
    );

DROP POLICY IF EXISTS patient_conditions_self_select ON public."patient_conditions";
CREATE POLICY patient_conditions_self_select ON public."patient_conditions"
    FOR SELECT TO authenticated
    USING (
      "deleted_at" IS NULL
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        JOIN public."profiles" pr ON pr.id = p.profile_id
        WHERE p.id = "patient_conditions"."patient_id"
          AND p.clinic_id = "patient_conditions"."clinic_id"
          AND pr.auth_user_id = auth.uid()
      )
    );

DROP POLICY IF EXISTS patient_guardians_clinic_all ON public."patient_guardians";
CREATE POLICY patient_guardians_clinic_all ON public."patient_guardians"
    FOR ALL TO authenticated
    USING (
      public.user_has_clinic_access("clinic_id")
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        WHERE p.id = "patient_guardians"."patient_id"
          AND p.clinic_id = "patient_guardians"."clinic_id"
      )
    )
    WITH CHECK (
      public.user_has_clinic_access("clinic_id")
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        WHERE p.id = "patient_guardians"."patient_id"
          AND p.clinic_id = "patient_guardians"."clinic_id"
      )
    );

DROP POLICY IF EXISTS patient_guardians_self_select ON public."patient_guardians";
CREATE POLICY patient_guardians_self_select ON public."patient_guardians"
    FOR SELECT TO authenticated
    USING (
      "deleted_at" IS NULL
      AND EXISTS (
        SELECT 1 FROM public."patients" p
        JOIN public."profiles" pr ON pr.id = p.profile_id
        WHERE p.id = "patient_guardians"."patient_id"
          AND p.clinic_id = "patient_guardians"."clinic_id"
          AND pr.auth_user_id = auth.uid()
      )
    );

-- ---------------------------------------------------------------------------
-- 7. Seed Phase 1 RBAC Permissions & Backfill Tenant Role Grants
-- ---------------------------------------------------------------------------
WITH phase1_perms ("name", "description", "category_name", "group_name") AS (
  VALUES
    ('patients.view',              'Can view patient list and summary',             'Clinical',       'Patients Management'),
    ('patients.create',            'Can register new patients',                     'Clinical',       'Patients Management'),
    ('patients.update',            'Can edit patient profile details',              'Clinical',       'Patients Management'),
    ('patients.archive',           'Can archive patient records',                   'Clinical',       'Patients Management'),
    ('patients.restore',           'Can restore archived patient records',          'Clinical',       'Patients Management'),
    ('patients.view_sensitive',    'Can view sensitive clinical patient fields',    'Clinical',       'Patients Management'),
    ('patients.view_identifiers',  'Can view national ID and sensitive identifiers','Clinical',       'Patients Management'),
    ('patients.view_all_branches', 'Can view patients across all clinic branches',  'Clinical',       'Patients Management'),
    ('patients.manage_contacts',   'Can manage patient contact & address details',  'Clinical',       'Patients Management'),
    ('patients.manage_guardians',  'Can manage patient guardians & emergency contacts', 'Clinical',   'Patients Management'),
    ('patients.manage_allergies',  'Can manage patient allergies',                  'Clinical',       'Patients Management'),
    ('patients.manage_conditions', 'Can manage patient chronic/medical conditions', 'Clinical',       'Patients Management'),
    ('patients.manage_insurance',  'Can manage patient insurance policies',         'Billing & Finance', 'Patients Management'),
    ('patients.export',            'Can export patient data',                       'Clinical',       'Patients Management'),
    ('patients.merge',             'Can merge duplicate patient records',           'Administration', 'Patients Management'),
    ('branches.access_all',        'Can access records across all clinic branches', 'Administration', 'Staff & User Roles')
)
INSERT INTO public."permissions" ("id", "name", "description", "category_id", "group_id")
SELECT
  gen_random_uuid(),
  d."name",
  d."description",
  c."id",
  g."id"
FROM phase1_perms d
LEFT JOIN public."permission_categories" c ON c."name" = d."category_name"
LEFT JOIN public."permission_groups" g ON g."name" = d."group_name"
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "category_id" = EXCLUDED."category_id",
  "group_id"    = EXCLUDED."group_id",
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

-- Grant Phase 1 permissions to existing tenant roles idempotently
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT id, tenant_id, name
    FROM public."roles"
    WHERE "deleted_at" IS NULL
  LOOP
    IF r.name IN ('Super Admin', 'Tenant Owner', 'Administrator') THEN
      INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
      SELECT gen_random_uuid(), r.tenant_id, r.id, p.id
      FROM public."permissions" p
      WHERE p."name" LIKE 'patients.%' OR p."name" = 'branches.access_all'
      ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
    ELSIF r.name = 'Manager' THEN
      INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
      SELECT gen_random_uuid(), r.tenant_id, r.id, p.id
      FROM public."permissions" p
      WHERE p."name" IN (
        'patients.view', 'patients.create', 'patients.update', 'patients.archive',
        'patients.restore', 'patients.view_identifiers', 'patients.view_all_branches',
        'patients.manage_contacts', 'patients.manage_guardians', 'patients.manage_insurance',
        'patients.export', 'branches.access_all'
      )
      ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
    ELSIF r.name = 'Doctor' THEN
      INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
      SELECT gen_random_uuid(), r.tenant_id, r.id, p.id
      FROM public."permissions" p
      WHERE p."name" IN (
        'patients.view', 'patients.create', 'patients.update', 'patients.view_sensitive',
        'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
        'patients.manage_allergies', 'patients.manage_conditions'
      )
      ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
    ELSIF r.name = 'Nurse' THEN
      INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
      SELECT gen_random_uuid(), r.tenant_id, r.id, p.id
      FROM public."permissions" p
      WHERE p."name" IN (
        'patients.view', 'patients.view_sensitive', 'patients.manage_allergies', 'patients.manage_conditions'
      )
      ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
    ELSIF r.name IN ('Receptionist', 'Staff') THEN
      INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
      SELECT gen_random_uuid(), r.tenant_id, r.id, p.id
      FROM public."permissions" p
      WHERE p."name" IN (
        'patients.view', 'patients.create', 'patients.update', 'patients.view_identifiers',
        'patients.manage_contacts', 'patients.manage_guardians', 'patients.manage_insurance'
      )
      ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
    ELSIF r.name = 'Viewer' THEN
      INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
      SELECT gen_random_uuid(), r.tenant_id, r.id, p.id
      FROM public."permissions" p
      WHERE p."name" IN ('patients.view')
      ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
    END IF;
  END LOOP;
END $$;

-- Update seed_tenant_default_rbac so newly registered clinics also receive Phase 1 grants
CREATE OR REPLACE FUNCTION public.seed_tenant_default_rbac(target_tenant_id UUID)
RETURNS VOID AS $$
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

  SELECT id INTO super_admin_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Super Admin';
  SELECT id INTO owner_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Tenant Owner';
  SELECT id INTO admin_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Administrator';
  SELECT id INTO manager_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Manager';
  SELECT id INTO doctor_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Doctor';
  SELECT id INTO nurse_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Nurse';
  SELECT id INTO staff_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Staff';
  SELECT id INTO receptionist_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Receptionist';
  SELECT id INTO cashier_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Cashier';
  SELECT id INTO pharmacist_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Pharmacist';
  SELECT id INTO viewer_id FROM public."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Viewer';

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
  SELECT gen_random_uuid(), target_tenant_id, viewer_id, id FROM public."permissions"
  WHERE "name" IN ('patient.read', 'patients.view', 'appointment.read', 'invoice.read')
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, staff_id, id FROM public."permissions"
  WHERE "name" IN (
    'patient.create', 'patient.update', 'patients.view', 'patients.create', 'patients.update',
    'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
    'patients.manage_insurance', 'appointment.create', 'appointment.cancel'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, receptionist_id, id FROM public."permissions"
  WHERE "name" IN (
    'patient.create', 'patient.update', 'patients.view', 'patients.create', 'patients.update',
    'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
    'patients.manage_insurance', 'appointment.create', 'appointment.cancel'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, nurse_id, id FROM public."permissions"
  WHERE "name" IN (
    'patients.view', 'patients.view_sensitive', 'patients.manage_allergies', 'patients.manage_conditions'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, doctor_id, id FROM public."permissions"
  WHERE "name" IN (
    'patient.update', 'patients.view', 'patients.create', 'patients.update', 'patients.view_sensitive',
    'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
    'patients.manage_allergies', 'patients.manage_conditions', 'doctor.schedule.edit'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, pharmacist_id, id FROM public."permissions"
  WHERE "name" IN ('inventory.stock.update', 'inventory.stock.transfer')
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, cashier_id, id FROM public."permissions"
  WHERE "name" IN ('invoice.refund')
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO public."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, manager_id, id FROM public."permissions"
  WHERE "name" IN (
    'patient.export', 'patients.archive', 'patients.restore', 'patients.view_all_branches',
    'patients.export', 'branches.access_all', 'settings.roles.manage'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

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
$$ LANGUAGE plpgsql;
