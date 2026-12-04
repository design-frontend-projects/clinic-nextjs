-- ============================================================================
-- 0001_initial_tenant_schema.sql
-- Versioned Tenant Schema Template for Schema-per-Tenant Isolation
--
-- Placeholders (substituted ONLY after strict allowlist validation):
--   {{SCHEMA_IDENT}}   -> double-quoted validated identifier, e.g. "bluecare_clinic_schema"
--   {{SCHEMA_LITERAL}} -> single-quoted validated literal,    e.g. 'bluecare_clinic_schema'
--
-- Security Invariants:
--   - Does NOT create or touch auth.*, storage.*, realtime.*, or clinic_core.*
--   - Enables RLS on every table as defense-in-depth
--   - Revokes ALL schema/table/sequence/function grants from PUBLIC, anon, authenticated
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS {{SCHEMA_IDENT}};

REVOKE ALL ON SCHEMA {{SCHEMA_IDENT}} FROM PUBLIC;
REVOKE ALL ON SCHEMA {{SCHEMA_IDENT}} FROM anon;
REVOKE ALL ON SCHEMA {{SCHEMA_IDENT}} FROM authenticated;

-- ----------------------------------------------------------------------------
-- 1. Tenant-Local PostgreSQL Enum Types
-- ----------------------------------------------------------------------------

DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."AppointmentStatus" AS ENUM ('scheduled', 'checked_in', 'completed', 'cancelled', 'no_show'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."BillingItemCategory" AS ENUM ('consultation', 'lab', 'pharmacy', 'prescription', 'procedure', 'other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."BranchStatus" AS ENUM ('active', 'inactive'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."ClaimStatus" AS ENUM ('submitted', 'approved', 'rejected', 'processing'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."ClinicStatus" AS ENUM ('active', 'suspended', 'trial', 'under_review', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."EncounterType" AS ENUM ('consultation', 'follow_up', 'emergency', 'procedure'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."Gender" AS ENUM ('male', 'female', 'other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."InsuranceDeductionType" AS ENUM ('fixed', 'percentage'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."InvoiceStatus" AS ENUM ('draft', 'issued', 'paid', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."LabOrderStatus" AS ENUM ('ordered', 'in_progress', 'completed', 'confirmed', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."PaymentStatus" AS ENUM ('pending', 'paid', 'refunded'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."PharmacySaleStatus" AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."PrescriptionStatus" AS ENUM ('active', 'completed', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."ProfileRole" AS ENUM ('owner', 'staff', 'doctor', 'admin', 'patient', 'app_owner', 'super_admin', 'pharmacist', 'receptionist'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."PurchaseOrderStatus" AS ENUM ('DRAFT', 'ORDERED', 'RECEIVED', 'CANCELLED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."StockMovementType" AS ENUM ('PURCHASE', 'SALE', 'ADJUSTMENT', 'EXPIRED', 'TRANSFER_IN', 'TRANSFER_OUT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE {{SCHEMA_IDENT}}."UserStatus" AS ENUM ('active', 'inactive', 'blocked'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 2. Shared Trigger Utility
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."updated_at" := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Core Clinic Organization, Branches, Profiles & Tenant Configuration
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."clinics" (
  "id"                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"                    TEXT NOT NULL,
  "registration_number"     TEXT,
  "email"                   TEXT,
  "phone"                   TEXT,
  "subscription_plan"       TEXT,
  "status"                  {{SCHEMA_IDENT}}."ClinicStatus" NOT NULL DEFAULT 'trial'::{{SCHEMA_IDENT}}."ClinicStatus",
  "request_ref"             TEXT UNIQUE,
  "activated_at"            TIMESTAMP,
  "reviewed_by"             UUID,
  "reviewed_at"             TIMESTAMP,
  "rejection_reason"        TEXT,
  "created_at"              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "is_primary"              BOOLEAN DEFAULT FALSE,
  "auth_user_id"            UUID,
  "onboarding_completed_at" TIMESTAMP,
  "have_pharmacy"           BOOLEAN DEFAULT FALSE,
  "have_lab"                BOOLEAN DEFAULT FALSE,
  "have_radio_center"       BOOLEAN DEFAULT FALSE,
  "specialty_id"            UUID
);

CREATE INDEX IF NOT EXISTS "clinics_status_idx" ON {{SCHEMA_IDENT}}."clinics" ("status");
CREATE INDEX IF NOT EXISTS "clinics_auth_user_id_idx" ON {{SCHEMA_IDENT}}."clinics" ("auth_user_id");
CREATE INDEX IF NOT EXISTS "clinics_specialty_id_idx" ON {{SCHEMA_IDENT}}."clinics" ("specialty_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."branches" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "owner_id"   UUID,
  "clinic_id"  UUID REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE SET NULL,
  "name"       TEXT NOT NULL,
  "address"    TEXT,
  "phone"      TEXT,
  "status"     {{SCHEMA_IDENT}}."BranchStatus" NOT NULL DEFAULT 'active'::{{SCHEMA_IDENT}}."BranchStatus",
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "branches_clinic_id_idx" ON {{SCHEMA_IDENT}}."branches" ("clinic_id");
CREATE INDEX IF NOT EXISTS "branches_owner_id_idx" ON {{SCHEMA_IDENT}}."branches" ("owner_id");
CREATE UNIQUE INDEX IF NOT EXISTS "branches_owner_lower_name_key"
  ON {{SCHEMA_IDENT}}."branches" ("owner_id", lower(btrim("name")))
  WHERE "owner_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."clinic_branches" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "branch_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."branches"("id") ON DELETE CASCADE,
  "is_primary" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "clinic_branches_clinic_id_branch_id_key" UNIQUE ("clinic_id", "branch_id")
);

CREATE INDEX IF NOT EXISTS "clinic_branches_clinic_id_idx" ON {{SCHEMA_IDENT}}."clinic_branches" ("clinic_id");
CREATE INDEX IF NOT EXISTS "clinic_branches_branch_id_idx" ON {{SCHEMA_IDENT}}."clinic_branches" ("branch_id");
CREATE UNIQUE INDEX IF NOT EXISTS "clinic_branches_one_primary_per_clinic_idx"
  ON {{SCHEMA_IDENT}}."clinic_branches" ("clinic_id")
  WHERE "is_primary" = TRUE;

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."profiles" (
  "id"                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "full_name"             TEXT,
  "email"                 TEXT,
  "phone"                 TEXT,
  "specialty"             TEXT,
  "status"                {{SCHEMA_IDENT}}."UserStatus" NOT NULL DEFAULT 'active'::{{SCHEMA_IDENT}}."UserStatus",
  "created_at"            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "is_profile_completed"  BOOLEAN DEFAULT FALSE,
  "address"               JSONB,
  "auth_user_id"          UUID NOT NULL UNIQUE,
  "tenant_id"             UUID REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "role"                  {{SCHEMA_IDENT}}."ProfileRole",
  "is_owner"              BOOLEAN NOT NULL DEFAULT FALSE,
  "clinic_id"             UUID REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"             UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "available_from"        TEXT DEFAULT '09:00',
  "available_to"          TEXT DEFAULT '17:00',
  "slot_duration_minutes" INTEGER NOT NULL DEFAULT 30 CHECK ("slot_duration_minutes" IN (15, 30)),
  "available_days"        INTEGER[] NOT NULL DEFAULT ARRAY[0, 1, 2, 3, 4]
);

CREATE INDEX IF NOT EXISTS "profiles_auth_user_id_idx" ON {{SCHEMA_IDENT}}."profiles" ("auth_user_id");
CREATE INDEX IF NOT EXISTS "profiles_tenant_id_idx" ON {{SCHEMA_IDENT}}."profiles" ("tenant_id");
CREATE INDEX IF NOT EXISTS "profiles_branch_id_idx" ON {{SCHEMA_IDENT}}."profiles" ("branch_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."profile_branches" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "profile_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE CASCADE,
  "clinic_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "branch_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."branches"("id") ON DELETE CASCADE,
  "is_primary" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "profile_branches_profile_clinic_branch_key" UNIQUE ("profile_id", "clinic_id", "branch_id")
);

CREATE INDEX IF NOT EXISTS "profile_branches_profile_id_idx" ON {{SCHEMA_IDENT}}."profile_branches" ("profile_id");
CREATE INDEX IF NOT EXISTS "profile_branches_clinic_id_idx" ON {{SCHEMA_IDENT}}."profile_branches" ("clinic_id");
CREATE INDEX IF NOT EXISTS "profile_branches_branch_id_idx" ON {{SCHEMA_IDENT}}."profile_branches" ("branch_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."doctor_specialties" (
  "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "profile_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE CASCADE,
  "specialty_id" UUID NOT NULL,
  "created_at"   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "doctor_specialties_profile_id_specialty_id_key" UNIQUE ("profile_id", "specialty_id")
);

CREATE INDEX IF NOT EXISTS "doctor_specialties_profile_id_idx" ON {{SCHEMA_IDENT}}."doctor_specialties" ("profile_id");
CREATE INDEX IF NOT EXISTS "doctor_specialties_specialty_id_idx" ON {{SCHEMA_IDENT}}."doctor_specialties" ("specialty_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."tenant_configuration" (
  "id"                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "singleton_key"            VARCHAR(32) NOT NULL UNIQUE DEFAULT 'default',
  "clinic_profile"           JSONB NOT NULL DEFAULT '{}'::jsonb,
  "branding"                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  "default_branch_id"        UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id") ON DELETE SET NULL,
  "currency"                 VARCHAR(8) NOT NULL DEFAULT 'USD',
  "timezone"                 VARCHAR(64) NOT NULL DEFAULT 'UTC',
  "locale"                   VARCHAR(16) NOT NULL DEFAULT 'en',
  "date_format"              VARCHAR(32) NOT NULL DEFAULT 'yyyy-MM-dd',
  "time_format"              VARCHAR(32) NOT NULL DEFAULT 'HH:mm',
  "enabled_modules"          JSONB NOT NULL DEFAULT '{}'::jsonb,
  "operational_settings"     JSONB NOT NULL DEFAULT '{}'::jsonb,
  "notification_preferences" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "updated_by"               UUID,
  "created_at"               TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"               TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."schema_migrations" (
  "version"     VARCHAR(64) PRIMARY KEY,
  "name"        VARCHAR(255) NOT NULL,
  "checksum"    VARCHAR(64) NOT NULL,
  "applied_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "duration_ms" INTEGER
);

-- ----------------------------------------------------------------------------
-- 4. Document Sequences & Patients
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."document_sequences" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "document_type"  TEXT NOT NULL,
  "prefix"         TEXT NOT NULL DEFAULT '',
  "padding"        INTEGER NOT NULL DEFAULT 5 CHECK ("padding" BETWEEN 1 AND 12),
  "reset_period"   TEXT NOT NULL DEFAULT 'never' CHECK ("reset_period" IN ('never', 'yearly', 'monthly')),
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
  ON {{SCHEMA_IDENT}}."document_sequences" ("tenant_id", "document_type");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."patients" (
  "id"                             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"                      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "branch_id"                      UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "patient_number"                 VARCHAR(32) NOT NULL DEFAULT '',
  "first_name"                     TEXT,
  "middle_name"                    TEXT,
  "last_name"                      TEXT,
  "preferred_name"                 TEXT,
  "gender"                         {{SCHEMA_IDENT}}."Gender",
  "date_of_birth"                  DATE,
  "national_id"                    VARCHAR(64),
  "nationality"                    VARCHAR(64),
  "marital_status"                 VARCHAR(32),
  "occupation"                     TEXT,
  "blood_type"                     VARCHAR(8) CHECK ("blood_type" IS NULL OR "blood_type" IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'unknown')),
  "phone"                          TEXT,
  "secondary_phone"                TEXT,
  "email"                          TEXT,
  "address"                        TEXT,
  "preferred_contact_method"       VARCHAR(24) DEFAULT 'phone',
  "preferred_language"             VARCHAR(16) DEFAULT 'en',
  "phone_verified"                 BOOLEAN NOT NULL DEFAULT FALSE,
  "email_verified"                 BOOLEAN NOT NULL DEFAULT FALSE,
  "country"                        VARCHAR(64),
  "state_governorate"              VARCHAR(128),
  "city"                           VARCHAR(128),
  "district"                       VARCHAR(128),
  "street"                         TEXT,
  "building_number"                VARCHAR(64),
  "apartment_unit"                 VARCHAR(64),
  "postal_code"                    VARCHAR(32),
  "address_notes"                  TEXT,
  "emergency_contact_name"         TEXT,
  "emergency_contact_relationship" VARCHAR(64),
  "emergency_contact_phone"        TEXT,
  "emergency_contact_alt_phone"    TEXT,
  "emergency_contact_notes"        TEXT,
  "status"                         VARCHAR(24) NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'inactive', 'archived', 'deceased')),
  "registration_source"            VARCHAR(32) NOT NULL DEFAULT 'staff',
  "registered_by"                  UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "registered_at"                  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived_at"                    TIMESTAMPTZ,
  "archived_by"                    UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "deceased_at"                    TIMESTAMPTZ,
  "created_at"                     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "profile_id"                     UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  "deleted_at"                     TIMESTAMP,
  "updated_at"                     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "patients_clinic_id_id_key" UNIQUE ("clinic_id", "id"),
  CONSTRAINT "patients_clinic_id_patient_number_key" UNIQUE ("clinic_id", "patient_number")
);

CREATE INDEX IF NOT EXISTS "patients_clinic_id_idx" ON {{SCHEMA_IDENT}}."patients" ("clinic_id");
CREATE INDEX IF NOT EXISTS "patients_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."patients" ("clinic_id", "updated_at", "id");
CREATE INDEX IF NOT EXISTS "patients_clinic_id_phone_idx" ON {{SCHEMA_IDENT}}."patients" ("clinic_id", "phone");
CREATE INDEX IF NOT EXISTS "patients_clinic_status_idx" ON {{SCHEMA_IDENT}}."patients" ("clinic_id", "status") WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "patients_clinic_national_id_idx" ON {{SCHEMA_IDENT}}."patients" ("clinic_id", "national_id") WHERE "national_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "patients_clinic_name_idx" ON {{SCHEMA_IDENT}}."patients" ("clinic_id", lower("first_name"), lower("last_name"));
CREATE INDEX IF NOT EXISTS "patients_first_name_trgm_idx" ON {{SCHEMA_IDENT}}."patients" USING gin ("first_name" public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "patients_last_name_trgm_idx" ON {{SCHEMA_IDENT}}."patients" USING gin ("last_name" public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "patients_number_trgm_idx" ON {{SCHEMA_IDENT}}."patients" USING gin ("patient_number" public.gin_trgm_ops);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."patient_allergies" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"       UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "patient_id"      UUID NOT NULL,
  "allergen"        TEXT NOT NULL,
  "allergy_type"    VARCHAR(32) NOT NULL DEFAULT 'drug' CHECK ("allergy_type" IN ('drug', 'food', 'environmental', 'biologic', 'other')),
  "severity"        VARCHAR(24) NOT NULL DEFAULT 'moderate' CHECK ("severity" IN ('mild', 'moderate', 'severe', 'life_threatening')),
  "reaction"        TEXT,
  "clinical_status" VARCHAR(24) NOT NULL DEFAULT 'active' CHECK ("clinical_status" IN ('active', 'inactive', 'resolved')),
  "onset_date"      DATE,
  "notes"           TEXT,
  "recorded_by"     UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"      TIMESTAMPTZ,
  CONSTRAINT "patient_allergies_clinic_patient_fk"
    FOREIGN KEY ("clinic_id", "patient_id") REFERENCES {{SCHEMA_IDENT}}."patients"("clinic_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "patient_allergies_clinic_id_patient_id_idx"
  ON {{SCHEMA_IDENT}}."patient_allergies" ("clinic_id", "patient_id") WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."patient_conditions" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"           UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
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
  "recorded_by"         UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "created_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"          TIMESTAMPTZ,
  CONSTRAINT "patient_conditions_dates_check" CHECK ("resolved_date" IS NULL OR "onset_date" IS NULL OR "resolved_date" >= "onset_date"),
  CONSTRAINT "patient_conditions_clinic_patient_fk"
    FOREIGN KEY ("clinic_id", "patient_id") REFERENCES {{SCHEMA_IDENT}}."patients"("clinic_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "patient_conditions_clinic_id_patient_id_idx"
  ON {{SCHEMA_IDENT}}."patient_conditions" ("clinic_id", "patient_id") WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."patient_guardians" (
  "id"                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"            UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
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
  "recorded_by"          UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "created_at"           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"           TIMESTAMPTZ,
  CONSTRAINT "patient_guardians_clinic_patient_fk"
    FOREIGN KEY ("clinic_id", "patient_id") REFERENCES {{SCHEMA_IDENT}}."patients"("clinic_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "patient_guardians_clinic_id_patient_id_idx"
  ON {{SCHEMA_IDENT}}."patient_guardians" ("clinic_id", "patient_id") WHERE "deleted_at" IS NULL;

-- ----------------------------------------------------------------------------
-- 5. Billing Catalog, Appointments, Reviews & Encounters
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."billing_catalog_items" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "name_en"     TEXT NOT NULL,
  "name_ar"     TEXT NOT NULL,
  "category"    {{SCHEMA_IDENT}}."BillingItemCategory" NOT NULL DEFAULT 'other'::{{SCHEMA_IDENT}}."BillingItemCategory",
  "price"       DECIMAL(12, 2) NOT NULL DEFAULT 0,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_by"  UUID,
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_catalog_items_clinic_id_is_active_idx" ON {{SCHEMA_IDENT}}."billing_catalog_items" ("clinic_id", "is_active");
CREATE INDEX IF NOT EXISTS "billing_catalog_items_clinic_id_category_idx" ON {{SCHEMA_IDENT}}."billing_catalog_items" ("clinic_id", "category");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."appointments" (
  "id"               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"        UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "branch_id"        UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "patient_id"       UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id") ON DELETE CASCADE,
  "doctor_id"        UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "catalog_item_id"  UUID REFERENCES {{SCHEMA_IDENT}}."billing_catalog_items"("id") ON DELETE SET NULL,
  "appointment_date" TIMESTAMP NOT NULL,
  "status"           {{SCHEMA_IDENT}}."AppointmentStatus" NOT NULL DEFAULT 'scheduled'::{{SCHEMA_IDENT}}."AppointmentStatus",
  "notes"            TEXT,
  "created_at"       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"       TIMESTAMP,
  "updated_at"       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checked_in_at"    TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "appointments_appointment_date_idx" ON {{SCHEMA_IDENT}}."appointments" ("appointment_date");
CREATE INDEX IF NOT EXISTS "appointments_clinic_id_idx" ON {{SCHEMA_IDENT}}."appointments" ("clinic_id");
CREATE INDEX IF NOT EXISTS "appointments_catalog_item_id_idx" ON {{SCHEMA_IDENT}}."appointments" ("catalog_item_id");
CREATE INDEX IF NOT EXISTS "appointments_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."appointments" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."appointment_reviews" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "appointment_id" UUID NOT NULL UNIQUE REFERENCES {{SCHEMA_IDENT}}."appointments"("id") ON DELETE CASCADE,
  "clinic_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "patient_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id") ON DELETE CASCADE,
  "doctor_id"      UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "rating"         SMALLINT NOT NULL CHECK ("rating" BETWEEN 1 AND 5),
  "comment"        TEXT,
  "status"         TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'rejected')),
  "approved_by"    UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "approved_at"    TIMESTAMP,
  "created_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "appointment_reviews_clinic_id_status_idx" ON {{SCHEMA_IDENT}}."appointment_reviews" ("clinic_id", "status");
CREATE INDEX IF NOT EXISTS "appointment_reviews_patient_id_idx" ON {{SCHEMA_IDENT}}."appointment_reviews" ("patient_id");
CREATE INDEX IF NOT EXISTS "appointment_reviews_status_created_at_idx" ON {{SCHEMA_IDENT}}."appointment_reviews" ("status", "created_at" DESC);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."encounters" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "patient_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "branch_id"      UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "doctor_id"      UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "encounter_type" TEXT,
  "diagnosis"      TEXT,
  "encounter_date" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "appointment_id" UUID REFERENCES {{SCHEMA_IDENT}}."appointments"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
  "notes"          TEXT,
  "deleted_at"     TIMESTAMP,
  "updated_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "encounters_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."encounters" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."patient_body_charts" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"          UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "branch_id"          UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id") ON DELETE SET NULL,
  "patient_id"         UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id") ON DELETE CASCADE,
  "specialty_id"       UUID,
  "diagram_key"        VARCHAR(64) NOT NULL,
  "encounter_id"       UUID REFERENCES {{SCHEMA_IDENT}}."encounters"("id") ON DELETE SET NULL,
  "appointment_id"     UUID REFERENCES {{SCHEMA_IDENT}}."appointments"("id") ON DELETE SET NULL,
  "doctor_id"          UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "version"            INTEGER NOT NULL DEFAULT 1,
  "title"              VARCHAR(255),
  "overall_notes"      TEXT,
  "chart_data"         JSONB NOT NULL DEFAULT '{}'::jsonb,
  "animated_svg"       TEXT NOT NULL,
  "share_with_patient" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"         TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "patient_body_charts_clinic_patient_diagram_ver_idx"
  ON {{SCHEMA_IDENT}}."patient_body_charts" ("clinic_id", "patient_id", "diagram_key", "version" DESC);
CREATE INDEX IF NOT EXISTS "patient_body_charts_patient_created_idx"
  ON {{SCHEMA_IDENT}}."patient_body_charts" ("patient_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "patient_body_charts_encounter_idx"
  ON {{SCHEMA_IDENT}}."patient_body_charts" ("encounter_id");
CREATE INDEX IF NOT EXISTS "patient_body_charts_clinic_updated_idx"
  ON {{SCHEMA_IDENT}}."patient_body_charts" ("clinic_id", "updated_at", "id");

-- ----------------------------------------------------------------------------
-- 6. Invoices, Payments, Insurance & Lab/Medical Records
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."invoices" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"      UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "patient_id"     UUID REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "appointment_id" UUID REFERENCES {{SCHEMA_IDENT}}."appointments"("id") ON DELETE SET NULL,
  "created_by"     UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "invoice_type"   TEXT,
  "total_amount"   DECIMAL(12, 2),
  "status"         {{SCHEMA_IDENT}}."InvoiceStatus" NOT NULL DEFAULT 'draft'::{{SCHEMA_IDENT}}."InvoiceStatus",
  "created_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"     TIMESTAMP,
  "invoice_number" TEXT,
  "updated_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "invoices_appointment_id_idx" ON {{SCHEMA_IDENT}}."invoices" ("appointment_id");
CREATE INDEX IF NOT EXISTS "invoices_branch_id_idx" ON {{SCHEMA_IDENT}}."invoices" ("branch_id");
CREATE INDEX IF NOT EXISTS "invoices_created_by_idx" ON {{SCHEMA_IDENT}}."invoices" ("created_by");
CREATE INDEX IF NOT EXISTS "invoices_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."invoices" ("clinic_id", "updated_at", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_invoices_clinic_number"
  ON {{SCHEMA_IDENT}}."invoices" ("clinic_id", "invoice_number") WHERE "invoice_number" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "invoices_one_active_per_appointment_idx"
  ON {{SCHEMA_IDENT}}."invoices" ("appointment_id")
  WHERE "appointment_id" IS NOT NULL AND "status" <> 'cancelled'::{{SCHEMA_IDENT}}."InvoiceStatus" AND "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."invoice_items" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."invoices"("id") ON DELETE CASCADE,
  "catalog_item_id" UUID REFERENCES {{SCHEMA_IDENT}}."billing_catalog_items"("id") ON DELETE SET NULL,
  "category"        {{SCHEMA_IDENT}}."BillingItemCategory" NOT NULL DEFAULT 'other'::{{SCHEMA_IDENT}}."BillingItemCategory",
  "description"     TEXT,
  "quantity"        INTEGER,
  "unit_price"      DECIMAL(12, 2),
  "total_price"     DECIMAL(12, 2),
  "clinic_id"       UUID NOT NULL,
  "deleted_at"      TIMESTAMP,
  "updated_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "invoice_items_clinic_id_idx" ON {{SCHEMA_IDENT}}."invoice_items" ("clinic_id");
CREATE INDEX IF NOT EXISTS "invoice_items_catalog_item_id_idx" ON {{SCHEMA_IDENT}}."invoice_items" ("catalog_item_id");
CREATE INDEX IF NOT EXISTS "invoice_items_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."invoice_items" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."invoice_history" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"       UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "invoice_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."invoices"("id") ON DELETE CASCADE,
  "action"          TEXT NOT NULL,
  "changed_by"      UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "changed_by_name" TEXT,
  "changed_by_role" TEXT,
  "reason"          TEXT,
  "previous_data"   JSONB,
  "new_data"        JSONB,
  "created_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "invoice_history_invoice_id_created_at_idx" ON {{SCHEMA_IDENT}}."invoice_history" ("invoice_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "invoice_history_clinic_id_idx" ON {{SCHEMA_IDENT}}."invoice_history" ("clinic_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."payments" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."invoices"("id") ON DELETE CASCADE,
  "amount"         DECIMAL(12, 2),
  "payment_method" TEXT,
  "status"         {{SCHEMA_IDENT}}."PaymentStatus" NOT NULL DEFAULT 'pending'::{{SCHEMA_IDENT}}."PaymentStatus",
  "paid_at"        TIMESTAMP,
  "clinic_id"      UUID NOT NULL,
  "deleted_at"     TIMESTAMP,
  "updated_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "payments_clinic_id_idx" ON {{SCHEMA_IDENT}}."payments" ("clinic_id");
CREATE INDEX IF NOT EXISTS "payments_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."payments" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."lab_orders" (
  "id"                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"             UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "encounter_id"          UUID REFERENCES {{SCHEMA_IDENT}}."encounters"("id"),
  "patient_id"            UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "branch_id"             UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "doctor_id"             UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "test_name"             TEXT,
  "external_lab_provider" TEXT,
  "external_order_id"     TEXT,
  "status"                TEXT NOT NULL DEFAULT 'ordered',
  "doctor_notes"          TEXT,
  "confirmed_at"          TIMESTAMP,
  "confirmed_by"          UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "created_at"            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"            TIMESTAMP,
  "updated_at"            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "appointment_id"        UUID REFERENCES {{SCHEMA_IDENT}}."appointments"("id")
);

CREATE INDEX IF NOT EXISTS "lab_orders_appointment_id_idx" ON {{SCHEMA_IDENT}}."lab_orders" ("appointment_id");
CREATE INDEX IF NOT EXISTS "lab_orders_confirmed_by_idx" ON {{SCHEMA_IDENT}}."lab_orders" ("confirmed_by");
CREATE INDEX IF NOT EXISTS "lab_orders_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."lab_orders" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."lab_results" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "lab_order_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."lab_orders"("id") ON DELETE CASCADE,
  "result_data"     JSONB,
  "result_file_url" TEXT,
  "received_at"     TIMESTAMP,
  "clinic_id"       UUID NOT NULL,
  "deleted_at"      TIMESTAMP,
  "updated_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "lab_results_clinic_id_idx" ON {{SCHEMA_IDENT}}."lab_results" ("clinic_id");
CREATE INDEX IF NOT EXISTS "lab_results_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."lab_results" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."medical_records" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "patient_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id") ON DELETE CASCADE,
  "doctor_id"  UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "diagnosis"  TEXT,
  "treatment"  TEXT,
  "notes"      TEXT,
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP,
  "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "medical_records_clinic_id_updated_at_id_idx" ON {{SCHEMA_IDENT}}."medical_records" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."medical_files" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "patient_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "branch_id"   UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "file_type"   TEXT,
  "file_url"    TEXT NOT NULL,
  "uploaded_by" UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "medical_files_patient_id_idx" ON {{SCHEMA_IDENT}}."medical_files" ("patient_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."file_storage" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "patient_id"    UUID REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "related_table" TEXT,
  "related_id"    UUID,
  "file_url"      TEXT,
  "file_type"     TEXT,
  "created_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ----------------------------------------------------------------------------
-- 7. Medications, Prescriptions & Pharmacy Inventory
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."medications" (
  "id"                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"            UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "fhir_resource_type"   TEXT DEFAULT 'Medication',
  "code_system"          TEXT,
  "code"                 TEXT,
  "generic_name"         TEXT NOT NULL,
  "brand_name"           TEXT,
  "category"             TEXT,
  "strength"             TEXT,
  "form"                 TEXT,
  "route"                TEXT,
  "manufacturer"         TEXT,
  "barcode"              TEXT,
  "price"                DECIMAL(10, 2),
  "default_dosage"       TEXT,
  "default_frequency"    TEXT,
  "default_duration"     TEXT,
  "default_quantity"     INTEGER,
  "default_instructions" TEXT,
  "is_active"            BOOLEAN NOT NULL DEFAULT TRUE,
  "stopped_at"           TIMESTAMP,
  "stopped_by"           UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "stop_reason"          TEXT,
  "created_by"           UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "updated_by"           UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE SET NULL,
  "created_at"           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "medications_clinic_id_generic_name_strength_key" UNIQUE ("clinic_id", "generic_name", "strength")
);

CREATE INDEX IF NOT EXISTS "medications_clinic_id_is_active_idx" ON {{SCHEMA_IDENT}}."medications" ("clinic_id", "is_active");
CREATE INDEX IF NOT EXISTS "medications_clinic_id_category_idx" ON {{SCHEMA_IDENT}}."medications" ("clinic_id", "category");
CREATE INDEX IF NOT EXISTS "medications_code_idx" ON {{SCHEMA_IDENT}}."medications" ("code");
CREATE INDEX IF NOT EXISTS "medications_generic_name_idx" ON {{SCHEMA_IDENT}}."medications" ("generic_name");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."suppliers" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "name"           TEXT NOT NULL,
  "contact_person" TEXT,
  "phone"          TEXT,
  "email"          TEXT,
  "address"        TEXT,
  "created_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."medication_batches" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"          UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"          UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."branches"("id") ON DELETE CASCADE,
  "medication_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."medications"("id"),
  "batch_number"       TEXT,
  "expiry_date"        DATE NOT NULL,
  "purchase_price"     DECIMAL(10, 2),
  "selling_price"      DECIMAL(10, 2),
  "quantity_received"  INTEGER,
  "quantity_remaining" INTEGER,
  "supplier_id"        UUID REFERENCES {{SCHEMA_IDENT}}."suppliers"("id"),
  "received_at"        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "medication_batches_branch_id_medication_id_batch_number_key" UNIQUE ("branch_id", "medication_id", "batch_number")
);

CREATE INDEX IF NOT EXISTS "medication_batches_expiry_date_idx" ON {{SCHEMA_IDENT}}."medication_batches" ("expiry_date");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."pharmacy_inventory" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."branches"("id") ON DELETE CASCADE,
  "medication_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."medications"("id") ON DELETE CASCADE,
  "quantity"      INTEGER NOT NULL DEFAULT 0,
  "reorder_level" INTEGER NOT NULL DEFAULT 10,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "pharmacy_inventory_branch_id_medication_id_key" UNIQUE ("branch_id", "medication_id")
);

CREATE INDEX IF NOT EXISTS "pharmacy_inventory_branch_id_idx" ON {{SCHEMA_IDENT}}."pharmacy_inventory" ("branch_id");
CREATE INDEX IF NOT EXISTS "pharmacy_inventory_medication_id_idx" ON {{SCHEMA_IDENT}}."pharmacy_inventory" ("medication_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."pharmacy_sales" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"      UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "patient_id"     UUID REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "invoice_id"     UUID REFERENCES {{SCHEMA_IDENT}}."invoices"("id"),
  "status"         {{SCHEMA_IDENT}}."PharmacySaleStatus" NOT NULL DEFAULT 'PENDING'::{{SCHEMA_IDENT}}."PharmacySaleStatus",
  "total_amount"   DECIMAL(12, 2),
  "payment_method" TEXT,
  "created_by"     UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "created_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "pharmacy_sales_branch_id_idx" ON {{SCHEMA_IDENT}}."pharmacy_sales" ("branch_id");
CREATE INDEX IF NOT EXISTS "pharmacy_sales_created_at_idx" ON {{SCHEMA_IDENT}}."pharmacy_sales" ("created_at");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."pharmacy_sale_items" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "sale_id"             UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."pharmacy_sales"("id") ON DELETE CASCADE,
  "medication_batch_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."medication_batches"("id"),
  "quantity"            INTEGER NOT NULL,
  "unit_price"          DECIMAL(10, 2) NOT NULL,
  "total_price"         DECIMAL(12, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."prescriptions" (
  "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "branch_id"    UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "patient_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id") ON DELETE CASCADE,
  "doctor_id"    UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "encounter_id" UUID,
  "diagnosis"    TEXT,
  "notes"        TEXT,
  "status"       {{SCHEMA_IDENT}}."PrescriptionStatus" NOT NULL DEFAULT 'active'::{{SCHEMA_IDENT}}."PrescriptionStatus",
  "issued_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at"   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"   TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "prescriptions_clinic_id_idx" ON {{SCHEMA_IDENT}}."prescriptions" ("clinic_id");
CREATE INDEX IF NOT EXISTS "prescriptions_patient_id_idx" ON {{SCHEMA_IDENT}}."prescriptions" ("patient_id");
CREATE INDEX IF NOT EXISTS "prescriptions_doctor_id_idx" ON {{SCHEMA_IDENT}}."prescriptions" ("doctor_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."prescription_items" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"       UUID NOT NULL,
  "prescription_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."prescriptions"("id") ON DELETE CASCADE,
  "medication_id"   UUID REFERENCES {{SCHEMA_IDENT}}."medications"("id"),
  "medication_name" TEXT NOT NULL,
  "dosage"          TEXT,
  "frequency"       TEXT,
  "duration"        TEXT,
  "route"           TEXT,
  "quantity"        INTEGER,
  "instructions"    TEXT,
  "updated_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"      TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "prescription_items_prescription_id_idx" ON {{SCHEMA_IDENT}}."prescription_items" ("prescription_id");
CREATE INDEX IF NOT EXISTS "prescription_items_clinic_id_idx" ON {{SCHEMA_IDENT}}."prescription_items" ("clinic_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."prescription_dispenses" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"         UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"         UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "medical_record_id" UUID REFERENCES {{SCHEMA_IDENT}}."medical_records"("id"),
  "patient_id"        UUID REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "dispensed_by"      UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "dispensed_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"        TIMESTAMP,
  "updated_at"        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "prescription_dispenses_clinic_id_updated_at_id_idx"
  ON {{SCHEMA_IDENT}}."prescription_dispenses" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."prescription_dispense_items" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "dispense_id"         UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."prescription_dispenses"("id") ON DELETE CASCADE,
  "medication_batch_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."medication_batches"("id"),
  "quantity"            INTEGER NOT NULL,
  "unit_price"          DECIMAL(10, 2),
  "total_price"         DECIMAL(12, 2),
  "clinic_id"           UUID NOT NULL,
  "deleted_at"          TIMESTAMP,
  "updated_at"          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "prescription_dispense_items_clinic_id_idx" ON {{SCHEMA_IDENT}}."prescription_dispense_items" ("clinic_id");
CREATE INDEX IF NOT EXISTS "prescription_dispense_items_clinic_id_updated_at_id_idx"
  ON {{SCHEMA_IDENT}}."prescription_dispense_items" ("clinic_id", "updated_at", "id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."purchase_orders" (
  "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"    UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "supplier_id"  UUID REFERENCES {{SCHEMA_IDENT}}."suppliers"("id"),
  "status"       {{SCHEMA_IDENT}}."PurchaseOrderStatus" NOT NULL DEFAULT 'DRAFT'::{{SCHEMA_IDENT}}."PurchaseOrderStatus",
  "total_amount" DECIMAL(12, 2),
  "ordered_at"   TIMESTAMP,
  "received_at"  TIMESTAMP,
  "created_at"   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."purchase_order_items" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "purchase_order_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."purchase_orders"("id") ON DELETE CASCADE,
  "medication_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."medications"("id"),
  "quantity"          INTEGER NOT NULL,
  "unit_price"        DECIMAL(10, 2),
  "total_price"       DECIMAL(12, 2)
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."stock_movements" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"           UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "branch_id"           UUID REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "medication_batch_id" UUID REFERENCES {{SCHEMA_IDENT}}."medication_batches"("id"),
  "movement_type"       {{SCHEMA_IDENT}}."StockMovementType" NOT NULL,
  "quantity"            INTEGER NOT NULL,
  "reference_id"        UUID,
  "notes"               TEXT,
  "created_by"          UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "created_at"          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "stock_movements_medication_batch_id_idx" ON {{SCHEMA_IDENT}}."stock_movements" ("medication_batch_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."stock_transfers" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "from_branch_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "to_branch_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."branches"("id"),
  "transfer_status" TEXT NOT NULL DEFAULT 'pending',
  "initiated_by"    UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "approved_by"     UUID REFERENCES {{SCHEMA_IDENT}}."profiles"("id"),
  "created_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at"    TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "stock_transfers_transfer_status_idx" ON {{SCHEMA_IDENT}}."stock_transfers" ("transfer_status");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."stock_transfer_items" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "transfer_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."stock_transfers"("id") ON DELETE CASCADE,
  "medication_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."medications"("id"),
  "quantity"      INTEGER NOT NULL
);

-- ----------------------------------------------------------------------------
-- 8. Insurance
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."insurance_providers" (
  "id"                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"                         TEXT NOT NULL,
  "contact_email"                TEXT,
  "contact_phone"                TEXT,
  "clinic_id"                    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "covered_visits"               INTEGER,
  "created_at"                   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deduction_type"               {{SCHEMA_IDENT}}."InsuranceDeductionType" NOT NULL DEFAULT 'fixed'::{{SCHEMA_IDENT}}."InsuranceDeductionType",
  "deduction_value"              DECIMAL(12, 2) NOT NULL DEFAULT 0,
  "consultation_deduction_type"  {{SCHEMA_IDENT}}."InsuranceDeductionType",
  "consultation_deduction_value" DECIMAL(12, 2),
  "lab_deduction_type"           {{SCHEMA_IDENT}}."InsuranceDeductionType",
  "lab_deduction_value"          DECIMAL(12, 2),
  "pharmacy_deduction_type"      {{SCHEMA_IDENT}}."InsuranceDeductionType",
  "pharmacy_deduction_value"     DECIMAL(12, 2),
  "deleted_at"                   TIMESTAMP,
  "is_active"                    BOOLEAN NOT NULL DEFAULT TRUE,
  "updated_at"                   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "insurance_providers_clinic_id_idx" ON {{SCHEMA_IDENT}}."insurance_providers" ("clinic_id");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."patient_insurances" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "patient_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "provider_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."insurance_providers"("id"),
  "policy_number" TEXT,
  "valid_from"    DATE,
  "valid_to"      DATE,
  "clinic_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "created_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"    TIMESTAMP,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  "updated_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "visits_used"   INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS "patient_insurances_clinic_id_idx" ON {{SCHEMA_IDENT}}."patient_insurances" ("clinic_id");
CREATE INDEX IF NOT EXISTS "patient_insurances_patient_id_idx" ON {{SCHEMA_IDENT}}."patient_insurances" ("patient_id");
CREATE UNIQUE INDEX IF NOT EXISTS "patient_insurances_patient_provider_live_uq"
  ON {{SCHEMA_IDENT}}."patient_insurances" ("patient_id", "provider_id")
  WHERE "deleted_at" IS NULL;

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."insurance_claims" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinic_id"       UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id"),
  "patient_id"      UUID REFERENCES {{SCHEMA_IDENT}}."patients"("id"),
  "encounter_id"    UUID REFERENCES {{SCHEMA_IDENT}}."encounters"("id"),
  "insurance_id"    UUID REFERENCES {{SCHEMA_IDENT}}."patient_insurances"("id"),
  "invoice_id"      UUID REFERENCES {{SCHEMA_IDENT}}."invoices"("id"),
  "claim_amount"    DECIMAL(12, 2),
  "approved_amount" DECIMAL(12, 2),
  "status"          {{SCHEMA_IDENT}}."ClaimStatus" NOT NULL DEFAULT 'submitted'::{{SCHEMA_IDENT}}."ClaimStatus",
  "submitted_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "insurance_claims_clinic_id_idx" ON {{SCHEMA_IDENT}}."insurance_claims" ("clinic_id");
CREATE INDEX IF NOT EXISTS "insurance_claims_invoice_id_idx" ON {{SCHEMA_IDENT}}."insurance_claims" ("invoice_id");

-- ----------------------------------------------------------------------------
-- 9. Notifications & WhatsApp Messaging
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."notifications" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"      UUID,
  "group_id"       UUID NOT NULL,
  "sender_id"      UUID NOT NULL,
  "sender_role"    TEXT NOT NULL,
  "sender_name"    TEXT,
  "recipient_id"   UUID NOT NULL,
  "recipient_role" TEXT NOT NULL,
  "title"          TEXT NOT NULL,
  "body"           TEXT NOT NULL,
  "category"       TEXT,
  "priority"       TEXT NOT NULL DEFAULT 'normal',
  "deep_link"      TEXT,
  "status"         TEXT NOT NULL DEFAULT 'unread',
  "delivered_at"   TIMESTAMP,
  "read_at"        TIMESTAMP,
  "is_active"      BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"     TIMESTAMP,
  "created_by"     UUID,
  "updated_by"     UUID,
  CONSTRAINT "notifications_group_id_recipient_id_key" UNIQUE ("group_id", "recipient_id")
);

CREATE INDEX IF NOT EXISTS "notifications_recipient_id_status_idx" ON {{SCHEMA_IDENT}}."notifications" ("recipient_id", "status");
CREATE INDEX IF NOT EXISTS "notifications_tenant_id_idx" ON {{SCHEMA_IDENT}}."notifications" ("tenant_id");
CREATE INDEX IF NOT EXISTS "notifications_group_id_idx" ON {{SCHEMA_IDENT}}."notifications" ("group_id");
CREATE INDEX IF NOT EXISTS "notifications_sender_id_created_at_idx" ON {{SCHEMA_IDENT}}."notifications" ("sender_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."whatsapp_templates" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"  UUID NOT NULL,
  "key"        TEXT NOT NULL,
  "name"       TEXT NOT NULL,
  "body_en"    TEXT NOT NULL,
  "body_ar"    TEXT,
  "variables"  JSONB NOT NULL DEFAULT '[]'::jsonb,
  "is_active"  BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by" UUID,
  CONSTRAINT "whatsapp_templates_tenant_id_key_key" UNIQUE ("tenant_id", "key")
);

CREATE INDEX IF NOT EXISTS "whatsapp_templates_tenant_id_is_active_idx" ON {{SCHEMA_IDENT}}."whatsapp_templates" ("tenant_id", "is_active");

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."whatsapp_messages" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"       UUID,
  "group_id"        UUID NOT NULL,
  "sender_id"       UUID NOT NULL,
  "sender_role"     TEXT NOT NULL,
  "recipient_kind"  TEXT NOT NULL CHECK ("recipient_kind" IN ('patient', 'profile')),
  "recipient_id"    UUID,
  "recipient_role"  TEXT,
  "to_phone"        TEXT NOT NULL,
  "body"            TEXT NOT NULL,
  "template_key"    TEXT,
  "status"          TEXT NOT NULL CHECK ("status" IN ('sent', 'failed')),
  "waha_message_id" TEXT,
  "error"           TEXT,
  "created_at"      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by"      UUID
);

CREATE INDEX IF NOT EXISTS "whatsapp_messages_tenant_id_created_at_idx" ON {{SCHEMA_IDENT}}."whatsapp_messages" ("tenant_id", "created_at");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_group_id_idx" ON {{SCHEMA_IDENT}}."whatsapp_messages" ("group_id");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_sender_id_created_at_idx" ON {{SCHEMA_IDENT}}."whatsapp_messages" ("sender_id", "created_at");

-- ----------------------------------------------------------------------------
-- 10. Tenant-Local RBAC & Audit Logs
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."permission_categories" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"   UUID,
  "name"        TEXT NOT NULL UNIQUE,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMP,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."permission_groups" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"   UUID,
  "name"        TEXT NOT NULL UNIQUE,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMP,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."permissions" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"        TEXT NOT NULL UNIQUE,
  "category_id" UUID REFERENCES {{SCHEMA_IDENT}}."permission_categories"("id"),
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by"  UUID,
  "deleted_at"  TIMESTAMP,
  "description" TEXT,
  "group_id"    UUID REFERENCES {{SCHEMA_IDENT}}."permission_groups"("id"),
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "tenant_id"   UUID,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by"  UUID
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."roles" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"        TEXT NOT NULL,
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by"  UUID,
  "deleted_at"  TIMESTAMP,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "is_system"   BOOLEAN NOT NULL DEFAULT FALSE,
  "tenant_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by"  UUID,
  CONSTRAINT "roles_tenant_id_name_key" UNIQUE ("tenant_id", "name")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."user_roles" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "profile_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE CASCADE,
  "role_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."roles"("id") ON DELETE CASCADE,
  "is_active"  BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP,
  "created_by" UUID,
  "updated_by" UUID,
  CONSTRAINT "user_roles_tenant_id_profile_id_role_id_key" UNIQUE ("tenant_id", "profile_id", "role_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."role_permissions" (
  "role_id"       UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."roles"("id") ON DELETE CASCADE,
  "permission_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."permissions"("id") ON DELETE CASCADE,
  "created_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by"    UUID,
  "deleted_at"    TIMESTAMP,
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  "is_deny"       BOOLEAN NOT NULL DEFAULT FALSE,
  "tenant_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "updated_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by"    UUID,
  CONSTRAINT "role_permissions_tenant_id_role_id_permission_id_key" UNIQUE ("tenant_id", "role_id", "permission_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."user_permissions" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "profile_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."profiles"("id") ON DELETE CASCADE,
  "permission_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."permissions"("id") ON DELETE CASCADE,
  "is_deny"       BOOLEAN NOT NULL DEFAULT FALSE,
  "expires_at"    TIMESTAMP,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"    TIMESTAMP,
  "created_by"    UUID,
  "updated_by"    UUID,
  CONSTRAINT "user_permissions_tenant_id_profile_id_permission_id_key" UNIQUE ("tenant_id", "profile_id", "permission_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."tenant_permissions" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "permission_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."permissions"("id") ON DELETE CASCADE,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"    TIMESTAMP,
  "created_by"    UUID,
  "updated_by"    UUID,
  CONSTRAINT "tenant_permissions_tenant_id_permission_id_key" UNIQUE ("tenant_id", "permission_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."tenant_roles" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "role_id"    UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."roles"("id") ON DELETE CASCADE,
  "is_active"  BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP,
  "created_by" UUID,
  "updated_by" UUID,
  CONSTRAINT "tenant_roles_tenant_id_role_id_key" UNIQUE ("tenant_id", "role_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."role_hierarchy" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"      UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "parent_role_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."roles"("id") ON DELETE CASCADE,
  "child_role_id"  UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."roles"("id") ON DELETE CASCADE,
  "is_active"      BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"     TIMESTAMP,
  "created_by"     UUID,
  "updated_by"     UUID,
  CONSTRAINT "role_hierarchy_tenant_id_parent_role_id_child_role_id_key" UNIQUE ("tenant_id", "parent_role_id", "child_role_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."role_groups" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "name"        TEXT NOT NULL,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMP,
  "created_by"  UUID,
  "updated_by"  UUID,
  CONSTRAINT "role_groups_tenant_id_name_key" UNIQUE ("tenant_id", "name")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."role_group_roles" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "role_group_id" UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."role_groups"("id") ON DELETE CASCADE,
  "role_id"       UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."roles"("id") ON DELETE CASCADE,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"    TIMESTAMP,
  "created_by"    UUID,
  "updated_by"    UUID,
  CONSTRAINT "role_group_roles_tenant_id_role_group_id_role_id_key" UNIQUE ("tenant_id", "role_group_id", "role_id")
);

CREATE TABLE IF NOT EXISTS {{SCHEMA_IDENT}}."audit_logs" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"   UUID NOT NULL REFERENCES {{SCHEMA_IDENT}}."clinics"("id") ON DELETE CASCADE,
  "action"      TEXT NOT NULL,
  "actor_id"    UUID,
  "actor_email" TEXT,
  "entity_type" TEXT,
  "entity_id"   UUID,
  "old_values"  JSONB,
  "new_values"  JSONB,
  "ip_address"  TEXT,
  "user_agent"  TEXT,
  "device"      TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMP,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE INDEX IF NOT EXISTS "audit_logs_tenant_action_created_idx" ON {{SCHEMA_IDENT}}."audit_logs" ("tenant_id", "action", "created_at");

-- ----------------------------------------------------------------------------
-- 11. Tenant-Local Permission Catalog Seed (33 Active Clinic Permissions)
-- ----------------------------------------------------------------------------

INSERT INTO {{SCHEMA_IDENT}}."permission_categories" ("id", "name", "description") VALUES
  (gen_random_uuid(), 'Clinical', 'Permissions related to patient care, diagnosis, and medical records'),
  (gen_random_uuid(), 'Billing & Finance', 'Permissions related to invoices, payments, and refunds'),
  (gen_random_uuid(), 'Inventory & Operations', 'Permissions related to pharmacy, stocks, and medical suppliers'),
  (gen_random_uuid(), 'Administration', 'Permissions related to staff profiles, roles, and settings')
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "is_active" = TRUE,
  "deleted_at" = NULL;

INSERT INTO {{SCHEMA_IDENT}}."permission_groups" ("id", "name", "description") VALUES
  (gen_random_uuid(), 'Patients Management', 'All permissions relating to patient profiles'),
  (gen_random_uuid(), 'Appointments Booking', 'All permissions relating to schedules and appointments'),
  (gen_random_uuid(), 'Invoicing & Payments', 'All permissions relating to invoices, payments, and claims'),
  (gen_random_uuid(), 'Pharmacy & Inventory', 'All permissions relating to drugs and stocks'),
  (gen_random_uuid(), 'Staff & User Roles', 'All permissions relating to staff profiles and role assignments')
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "is_active" = TRUE,
  "deleted_at" = NULL;

WITH perm_defs ("name", "description", "category_name", "group_name") AS (
  VALUES
    ('patient.read',               'Can view patient details',                         'Clinical',               'Patients Management'),
    ('patient.create',             'Can register new patients',                        'Clinical',               'Patients Management'),
    ('patient.update',             'Can edit patient details',                         'Clinical',               'Patients Management'),
    ('patient.delete',             'Can soft-delete patients',                         'Clinical',               'Patients Management'),
    ('patient.export',             'Can export patient data reports',                  'Clinical',               'Patients Management'),
    ('patients.view',              'Can view patient list and summary',                'Clinical',               'Patients Management'),
    ('patients.create',            'Can register new patients',                        'Clinical',               'Patients Management'),
    ('patients.update',            'Can edit patient profile details',                 'Clinical',               'Patients Management'),
    ('patients.archive',           'Can archive patient records',                      'Clinical',               'Patients Management'),
    ('patients.restore',           'Can restore archived patient records',             'Clinical',               'Patients Management'),
    ('patients.view_sensitive',    'Can view sensitive clinical patient fields',       'Clinical',               'Patients Management'),
    ('patients.view_identifiers',  'Can view national ID and sensitive identifiers',   'Clinical',               'Patients Management'),
    ('patients.view_all_branches', 'Can view patients across all clinic branches',     'Clinical',               'Patients Management'),
    ('patients.manage_contacts',   'Can manage patient contact & address details',     'Clinical',               'Patients Management'),
    ('patients.manage_guardians',  'Can manage patient guardians & emergency contacts','Clinical',               'Patients Management'),
    ('patients.manage_allergies',  'Can manage patient allergies',                     'Clinical',               'Patients Management'),
    ('patients.manage_conditions', 'Can manage patient chronic/medical conditions',    'Clinical',               'Patients Management'),
    ('patients.manage_insurance',  'Can manage patient insurance policies',            'Billing & Finance',      'Patients Management'),
    ('patients.export',            'Can export patient data',                          'Clinical',               'Patients Management'),
    ('patients.merge',             'Can merge duplicate patient records',              'Administration',         'Patients Management'),
    ('appointment.read',           'Can view appointments list',                       'Clinical',               'Appointments Booking'),
    ('appointment.create',         'Can schedule new appointments',                    'Clinical',               'Appointments Booking'),
  ('appointment.cancel',         'Can cancel scheduled appointments',                'Clinical',               'Appointments Booking'),
    ('doctor.schedule.edit',       'Can edit clinical calendars',                      'Clinical',               'Appointments Booking'),
    ('invoice.read',               'Can view billing records',                         'Billing & Finance',      'Invoicing & Payments'),
    ('invoice.refund',             'Can issue billing refunds',                        'Billing & Finance',      'Invoicing & Payments'),
    ('inventory.stock.update',     'Can update stock counts',                          'Inventory & Operations', 'Pharmacy & Inventory'),
    ('inventory.stock.transfer',   'Can transfer drugs between branches',              'Inventory & Operations', 'Pharmacy & Inventory'),
    ('settings.roles.manage',      'Can create, edit and assign user roles',           'Administration',         'Staff & User Roles'),
    ('settings.audit.read',        'Can read security audit trails',                   'Administration',         'Staff & User Roles'),
    ('settings.users.manage',      'Can invite, edit, and manage clinic personnel',    'Administration',         'Staff & User Roles'),
    ('clinic.manage',              'Can manage clinic configuration and branches',     'Administration',         'Staff & User Roles'),
    ('branches.access_all',        'Can access records across all clinic branches',    'Administration',         'Staff & User Roles')
)
INSERT INTO {{SCHEMA_IDENT}}."permissions" ("id", "name", "description", "category_id", "group_id")
SELECT gen_random_uuid(), d."name", d."description", c."id", g."id"
FROM perm_defs d
LEFT JOIN {{SCHEMA_IDENT}}."permission_categories" c ON c."name" = d."category_name"
LEFT JOIN {{SCHEMA_IDENT}}."permission_groups" g ON g."name" = d."group_name"
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "category_id" = EXCLUDED."category_id",
  "group_id"    = EXCLUDED."group_id",
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

-- ----------------------------------------------------------------------------
-- 12. Tenant-Scoped Functions & Triggers
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.claim_document_number(p_tenant_id UUID, p_document_type TEXT)
RETURNS TEXT
LANGUAGE plpgsql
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
    FROM {{SCHEMA_IDENT}}."document_sequences"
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

  INSERT INTO {{SCHEMA_IDENT}}."document_sequences"
      ("tenant_id", "document_type", "prefix", "padding", "reset_period", "include_period", "period_key", "current_value")
  VALUES
      (p_tenant_id, p_document_type, v_prefix, v_padding, v_reset_period, v_include_period, v_period_key, 1)
  ON CONFLICT ("tenant_id", "document_type", "period_key")
  DO UPDATE SET "current_value" = {{SCHEMA_IDENT}}."document_sequences"."current_value" + 1,
                "updated_at"    = CURRENT_TIMESTAMP
  RETURNING "current_value" INTO v_value;

  RETURN v_prefix
      || CASE WHEN v_include_period AND v_period_key <> '' THEN v_period_key || '-' ELSE '' END
      || lpad(v_value::TEXT, v_padding, '0');
END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.fn_patients_assign_number()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_parts TEXT[];
BEGIN
  IF NEW."patient_number" IS NULL OR btrim(NEW."patient_number") = '' THEN
    NEW."patient_number" := {{SCHEMA_IDENT}}.claim_document_number(NEW."clinic_id", 'patient');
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

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.enforce_profile_branch_clinic()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."branch_id" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM {{SCHEMA_IDENT}}."clinic_branches" cb
      WHERE cb."branch_id" = NEW."branch_id"
        AND cb."clinic_id" = NEW."tenant_id"
    ) THEN
      RAISE EXCEPTION 'branch_id % does not belong to tenant %', NEW."branch_id", NEW."tenant_id";
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.enforce_profile_branch_row_clinic()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM {{SCHEMA_IDENT}}."clinic_branches" cb
    WHERE cb."branch_id" = NEW."branch_id"
      AND cb."clinic_id" = NEW."clinic_id"
  ) THEN
    RAISE EXCEPTION 'branch_id % does not belong to clinic %', NEW."branch_id", NEW."clinic_id";
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.prevent_invoice_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Invoices cannot be deleted once created. Edit the invoice items instead.';
END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.prevent_invoice_history_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Invoice history records are immutable and cannot be updated or deleted.';
END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.seed_tenant_default_rbac(target_tenant_id UUID)
RETURNS VOID
LANGUAGE plpgsql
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
  INSERT INTO {{SCHEMA_IDENT}}."roles" ("id", "tenant_id", "name", "description", "is_system") VALUES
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

  SELECT id INTO super_admin_id  FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Super Admin';
  SELECT id INTO owner_id        FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Tenant Owner';
  SELECT id INTO admin_id        FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Administrator';
  SELECT id INTO manager_id      FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Manager';
  SELECT id INTO doctor_id       FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Doctor';
  SELECT id INTO nurse_id        FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Nurse';
  SELECT id INTO staff_id        FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Staff';
  SELECT id INTO receptionist_id FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Receptionist';
  SELECT id INTO cashier_id      FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Cashier';
  SELECT id INTO pharmacist_id   FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Pharmacist';
  SELECT id INTO viewer_id       FROM {{SCHEMA_IDENT}}."roles" WHERE "tenant_id" = target_tenant_id AND "name" = 'Viewer';

  INSERT INTO {{SCHEMA_IDENT}}."tenant_roles" ("id", "tenant_id", "role_id")
  SELECT gen_random_uuid(), target_tenant_id, id
  FROM {{SCHEMA_IDENT}}."roles"
  WHERE "tenant_id" = target_tenant_id AND "deleted_at" IS NULL
  ON CONFLICT ("tenant_id", "role_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_hierarchy" ("id", "tenant_id", "parent_role_id", "child_role_id") VALUES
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

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, viewer_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN ('patient.read', 'patients.view', 'appointment.read', 'invoice.read')
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, staff_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN (
    'patient.create', 'patient.update', 'patients.view', 'patients.create', 'patients.update',
    'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
    'patients.manage_insurance', 'appointment.create', 'appointment.cancel'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, receptionist_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN (
    'patient.create', 'patient.update', 'patients.view', 'patients.create', 'patients.update',
    'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
    'patients.manage_insurance', 'appointment.create', 'appointment.cancel'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, nurse_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN (
    'patients.view', 'patients.view_sensitive', 'patients.manage_allergies', 'patients.manage_conditions'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, doctor_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN (
    'patient.update', 'patients.view', 'patients.create', 'patients.update', 'patients.view_sensitive',
    'patients.view_identifiers', 'patients.manage_contacts', 'patients.manage_guardians',
    'patients.manage_allergies', 'patients.manage_conditions', 'doctor.schedule.edit'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, pharmacist_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN ('inventory.stock.update', 'inventory.stock.transfer')
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, cashier_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN ('invoice.refund')
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, manager_id, id FROM {{SCHEMA_IDENT}}."permissions"
  WHERE "name" IN (
    'patient.export', 'patients.archive', 'patients.restore', 'patients.view_all_branches',
    'patients.export', 'branches.access_all', 'settings.roles.manage'
  )
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, admin_id, id FROM {{SCHEMA_IDENT}}."permissions"
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, owner_id, id FROM {{SCHEMA_IDENT}}."permissions"
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;

  INSERT INTO {{SCHEMA_IDENT}}."role_permissions" ("id", "tenant_id", "role_id", "permission_id")
  SELECT gen_random_uuid(), target_tenant_id, super_admin_id, id FROM {{SCHEMA_IDENT}}."permissions"
  ON CONFLICT ("tenant_id", "role_id", "permission_id") DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION {{SCHEMA_IDENT}}.trg_fn_clinics_seed_default_rbac()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM {{SCHEMA_IDENT}}.seed_tenant_default_rbac(NEW."id");
  RETURN NEW;
END;
$$;

-- Bind Triggers
DROP TRIGGER IF EXISTS trg_clinics_seed_default_rbac ON {{SCHEMA_IDENT}}."clinics";
CREATE TRIGGER trg_clinics_seed_default_rbac
  AFTER INSERT ON {{SCHEMA_IDENT}}."clinics"
  FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.trg_fn_clinics_seed_default_rbac();

DROP TRIGGER IF EXISTS trg_patients_assign_number ON {{SCHEMA_IDENT}}."patients";
CREATE TRIGGER trg_patients_assign_number
  BEFORE INSERT ON {{SCHEMA_IDENT}}."patients"
  FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.fn_patients_assign_number();

DROP TRIGGER IF EXISTS trg_profiles_branch_clinic ON {{SCHEMA_IDENT}}."profiles";
CREATE TRIGGER trg_profiles_branch_clinic
  BEFORE INSERT OR UPDATE OF "branch_id", "tenant_id" ON {{SCHEMA_IDENT}}."profiles"
  FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.enforce_profile_branch_clinic();

DROP TRIGGER IF EXISTS trg_profile_branches_clinic ON {{SCHEMA_IDENT}}."profile_branches";
CREATE TRIGGER trg_profile_branches_clinic
  BEFORE INSERT OR UPDATE OF "branch_id", "clinic_id" ON {{SCHEMA_IDENT}}."profile_branches"
  FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.enforce_profile_branch_row_clinic();

DROP TRIGGER IF EXISTS trg_prevent_invoice_delete ON {{SCHEMA_IDENT}}."invoices";
CREATE TRIGGER trg_prevent_invoice_delete
  BEFORE DELETE ON {{SCHEMA_IDENT}}."invoices"
  FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.prevent_invoice_delete();

DROP TRIGGER IF EXISTS trg_prevent_invoice_history_mutation ON {{SCHEMA_IDENT}}."invoice_history";
CREATE TRIGGER trg_prevent_invoice_history_mutation
  BEFORE UPDATE OR DELETE ON {{SCHEMA_IDENT}}."invoice_history"
  FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.prevent_invoice_history_mutation();

-- updated_at triggers across sync & config tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'patients', 'appointments', 'encounters', 'lab_orders', 'invoices',
    'prescription_dispenses', 'medical_records', 'payments', 'lab_results',
    'invoice_items', 'prescription_dispense_items', 'tenant_configuration'
  ]
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I ON {{SCHEMA_IDENT}}.%I; CREATE TRIGGER %I BEFORE UPDATE ON {{SCHEMA_IDENT}}.%I FOR EACH ROW EXECUTE FUNCTION {{SCHEMA_IDENT}}.set_updated_at();',
      'trg_' || tbl || '_updated_at', tbl, 'trg_' || tbl || '_updated_at', tbl
    );
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 13. Defense-in-Depth RLS & Strict Privilege Lockdown (Backend-Only Schema)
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
