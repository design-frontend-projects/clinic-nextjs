-- ============================================================================
-- 36_clinic_core_schema.sql
-- Creates the centralized `clinic_core` SaaS platform schema (Modules A-E):
--   A. Platform Administration, Unified Permission Catalog & Audit Logs
--   B. Tenant Registry, Registrations, Memberships & Onboarding History
--   C. Subscription Plans, Features, Tenant Subscriptions & Entitlements
--   D. Platform Billing, Taxes, Discounts, Invoices, Payments & Refunds
--   E. Tenant Provisioning Queue & Schema Migration Ledger
--
-- Security:
--   - Backend-only schema: REVOKE ALL from PUBLIC, anon, authenticated
--   - Defense-in-depth RLS enabled on every table
--   - Immutable schema_name after provisioning + append-only audit logs
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS clinic_core;

REVOKE ALL ON SCHEMA clinic_core FROM PUBLIC;
REVOKE ALL ON SCHEMA clinic_core FROM anon;
REVOKE ALL ON SCHEMA clinic_core FROM authenticated;

-- ----------------------------------------------------------------------------
-- 1. Platform Enum Types
-- ----------------------------------------------------------------------------

DO $$ BEGIN CREATE TYPE clinic_core."CoreUserStatus" AS ENUM ('active', 'inactive', 'blocked'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."PlatformAdminRole" AS ENUM ('platform_owner', 'super_admin', 'platform_admin', 'billing_admin', 'support'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."PermissionScope" AS ENUM ('platform', 'tenant'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."TenantStatus" AS ENUM ('pending_approval', 'provisioning', 'active', 'suspended', 'rejected', 'archived'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."TenantApprovalStatus" AS ENUM ('pending', 'info_requested', 'approved', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."TenantProvisioningStatus" AS ENUM ('not_started', 'queued', 'running', 'completed', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."TenantMembershipRole" AS ENUM ('owner', 'admin', 'doctor', 'staff', 'receptionist', 'pharmacist', 'patient'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."TenantMembershipStatus" AS ENUM ('invited', 'active', 'inactive', 'blocked'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."BillingPeriod" AS ENUM ('monthly', 'quarterly', 'semi_annual', 'annual', 'lifetime'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."PlanStatus" AS ENUM ('active', 'inactive', 'archived'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."SubscriptionStatus" AS ENUM ('pending_approval', 'trial', 'active', 'past_due', 'grace_period', 'expired', 'suspended', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."PlatformInvoiceStatus" AS ENUM ('draft', 'open', 'paid', 'partially_paid', 'overdue', 'void', 'refunded'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."PlatformPaymentStatus" AS ENUM ('pending', 'succeeded', 'failed', 'refunded'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."PaymentMethodType" AS ENUM ('bank_transfer', 'card', 'cash', 'cheque', 'online'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."DiscountType" AS ENUM ('fixed', 'percentage'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."RefundStatus" AS ENUM ('pending', 'succeeded', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."ProvisioningJobType" AS ENUM ('initial_provision', 'retry_provision', 'upgrade_schema', 'verify_schema'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."ProvisioningJobStatus" AS ENUM ('queued', 'running', 'completed', 'failed', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."ProvisioningStepStatus" AS ENUM ('pending', 'running', 'completed', 'failed', 'skipped'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE clinic_core."TenantMigrationStatus" AS ENUM ('applying', 'applied', 'failed', 'rolled_back'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 2. Sequences & Utility Functions
-- ----------------------------------------------------------------------------

CREATE SEQUENCE IF NOT EXISTS clinic_core.tenant_code_seq START 1;
CREATE SEQUENCE IF NOT EXISTS clinic_core.tenant_request_ref_seq START 1;
CREATE SEQUENCE IF NOT EXISTS clinic_core.platform_invoice_seq START 1;

DO $$
DECLARE
  v_pub_last BIGINT;
BEGIN
  IF to_regclass('public.tenant_request_ref_seq') IS NOT NULL THEN
    SELECT last_value INTO v_pub_last FROM public.tenant_request_ref_seq;
    IF v_pub_last IS NOT NULL AND v_pub_last >= 1 THEN
      PERFORM setval('clinic_core.tenant_request_ref_seq', v_pub_last, TRUE);
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION clinic_core.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."updated_at" := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION clinic_core.next_tenant_code()
RETURNS TEXT
LANGUAGE sql
AS $$
  SELECT 'TNT-' || lpad(nextval('clinic_core.tenant_code_seq')::TEXT, 4, '0');
$$;

CREATE OR REPLACE FUNCTION clinic_core.next_platform_invoice_number()
RETURNS TEXT
LANGUAGE sql
AS $$
  SELECT 'PINV-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(nextval('clinic_core.platform_invoice_seq')::TEXT, 5, '0');
$$;

-- ----------------------------------------------------------------------------
-- 3. Module A: Platform Administration & Unified Permission Catalog
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS clinic_core."users" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "auth_user_id"      UUID NOT NULL UNIQUE,
  "email"             TEXT NOT NULL UNIQUE,
  "full_name"         TEXT,
  "phone"             TEXT,
  "avatar_url"        TEXT,
  "is_platform_admin" BOOLEAN NOT NULL DEFAULT FALSE,
  "platform_role"     clinic_core."PlatformAdminRole",
  "status"            clinic_core."CoreUserStatus" NOT NULL DEFAULT 'active'::clinic_core."CoreUserStatus",
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "users_status_idx" ON clinic_core."users" ("status");
CREATE INDEX IF NOT EXISTS "users_is_platform_admin_idx" ON clinic_core."users" ("is_platform_admin");

CREATE TABLE IF NOT EXISTS clinic_core."permission_categories" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"        TEXT NOT NULL UNIQUE,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMPTZ,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE TABLE IF NOT EXISTS clinic_core."permission_groups" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"        TEXT NOT NULL UNIQUE,
  "description" TEXT,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMPTZ,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE TABLE IF NOT EXISTS clinic_core."permissions" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"        TEXT NOT NULL UNIQUE,
  "description" TEXT,
  "scope"       clinic_core."PermissionScope" NOT NULL DEFAULT 'tenant'::clinic_core."PermissionScope",
  "category_id" UUID REFERENCES clinic_core."permission_categories"("id") ON DELETE SET NULL,
  "group_id"    UUID REFERENCES clinic_core."permission_groups"("id") ON DELETE SET NULL,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMPTZ,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE INDEX IF NOT EXISTS "permissions_scope_is_active_idx" ON clinic_core."permissions" ("scope", "is_active");

CREATE TABLE IF NOT EXISTS clinic_core."platform_roles" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"        TEXT NOT NULL UNIQUE,
  "description" TEXT,
  "is_system"   BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"  TIMESTAMPTZ,
  "created_by"  UUID,
  "updated_by"  UUID
);

CREATE TABLE IF NOT EXISTS clinic_core."platform_role_permissions" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "role_id"       UUID NOT NULL REFERENCES clinic_core."platform_roles"("id") ON DELETE CASCADE,
  "permission_id" UUID NOT NULL REFERENCES clinic_core."permissions"("id") ON DELETE CASCADE,
  "is_deny"       BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active"     BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by"    UUID,
  CONSTRAINT "platform_role_permissions_role_id_permission_id_key" UNIQUE ("role_id", "permission_id")
);

CREATE TABLE IF NOT EXISTS clinic_core."platform_user_roles" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    UUID NOT NULL REFERENCES clinic_core."users"("id") ON DELETE CASCADE,
  "role_id"    UUID NOT NULL REFERENCES clinic_core."platform_roles"("id") ON DELETE CASCADE,
  "is_active"  BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ,
  "created_by" UUID,
  CONSTRAINT "platform_user_roles_user_id_role_id_key" UNIQUE ("user_id", "role_id")
);

CREATE INDEX IF NOT EXISTS "platform_user_roles_user_id_is_active_idx" ON clinic_core."platform_user_roles" ("user_id", "is_active");

CREATE TABLE IF NOT EXISTS clinic_core."platform_settings" (
  "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "key"          TEXT NOT NULL UNIQUE,
  "value"        JSONB NOT NULL,
  "value_type"   TEXT NOT NULL DEFAULT 'json',
  "category"     TEXT NOT NULL DEFAULT 'general',
  "description"  TEXT,
  "is_sensitive" BOOLEAN NOT NULL DEFAULT FALSE,
  "updated_by"   UUID,
  "created_at"   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "platform_settings_category_idx" ON clinic_core."platform_settings" ("category");

-- ----------------------------------------------------------------------------
-- 4. Module B: Tenant Registry, Registrations, Memberships & History
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS clinic_core."tenants" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_code"         VARCHAR(32) NOT NULL UNIQUE,
  "slug"                VARCHAR(64) NOT NULL UNIQUE,
  "custom_domain"       TEXT UNIQUE,
  "tenant_name"         TEXT NOT NULL,
  "owner_user_id"       UUID NOT NULL REFERENCES clinic_core."users"("id") ON DELETE RESTRICT,
  "schema_name"         VARCHAR(63) UNIQUE CHECK (
    "schema_name" IS NULL
    OR (
      "schema_name" ~ '^[a-z][a-z0-9_]{0,48}_clinic_schema$'
      AND octet_length("schema_name") <= 63
    )
  ),
  "status"              clinic_core."TenantStatus" NOT NULL DEFAULT 'pending_approval'::clinic_core."TenantStatus",
  "approval_status"     clinic_core."TenantApprovalStatus" NOT NULL DEFAULT 'pending'::clinic_core."TenantApprovalStatus",
  "provisioning_status" clinic_core."TenantProvisioningStatus" NOT NULL DEFAULT 'not_started'::clinic_core."TenantProvisioningStatus",
  "subscription_status" clinic_core."SubscriptionStatus" NOT NULL DEFAULT 'pending_approval'::clinic_core."SubscriptionStatus",
  "schema_version"      VARCHAR(64),
  "contact_email"       TEXT,
  "contact_phone"       TEXT,
  "country"             VARCHAR(64),
  "address"             TEXT,
  "business_info"       JSONB,
  "suspension_reason"   TEXT,
  "created_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approved_at"         TIMESTAMPTZ,
  "provisioned_at"      TIMESTAMPTZ,
  "activated_at"        TIMESTAMPTZ,
  "suspended_at"        TIMESTAMPTZ,
  "created_by"          UUID,
  "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "tenants_owner_user_id_idx" ON clinic_core."tenants" ("owner_user_id");
CREATE INDEX IF NOT EXISTS "tenants_status_approval_status_idx" ON clinic_core."tenants" ("status", "approval_status");
CREATE INDEX IF NOT EXISTS "tenants_provisioning_status_idx" ON clinic_core."tenants" ("provisioning_status");

CREATE TABLE IF NOT EXISTS clinic_core."platform_audit_logs" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     UUID REFERENCES clinic_core."tenants"("id") ON DELETE SET NULL,
  "actor_user_id" UUID REFERENCES clinic_core."users"("id") ON DELETE SET NULL,
  "actor_email"   TEXT,
  "action"        TEXT NOT NULL,
  "entity_type"   TEXT,
  "entity_id"     UUID,
  "old_values"    JSONB,
  "new_values"    JSONB,
  "ip_address"    VARCHAR(45),
  "user_agent"    TEXT,
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "platform_audit_logs_tenant_created_idx" ON clinic_core."platform_audit_logs" ("tenant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "platform_audit_logs_action_created_idx" ON clinic_core."platform_audit_logs" ("action", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "platform_audit_logs_actor_created_idx" ON clinic_core."platform_audit_logs" ("actor_user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS clinic_core."platform_notifications" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"         UUID REFERENCES clinic_core."tenants"("id") ON DELETE SET NULL,
  "group_id"          UUID NOT NULL,
  "sender_user_id"    UUID REFERENCES clinic_core."users"("id") ON DELETE SET NULL,
  "recipient_user_id" UUID NOT NULL REFERENCES clinic_core."users"("id") ON DELETE CASCADE,
  "title"             TEXT NOT NULL,
  "body"              TEXT NOT NULL,
  "category"          TEXT,
  "priority"          TEXT NOT NULL DEFAULT 'normal',
  "deep_link"         TEXT,
  "status"            TEXT NOT NULL DEFAULT 'unread',
  "read_at"           TIMESTAMPTZ,
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "platform_notifications_group_id_recipient_user_id_key" UNIQUE ("group_id", "recipient_user_id")
);

CREATE INDEX IF NOT EXISTS "platform_notifications_recipient_status_idx" ON clinic_core."platform_notifications" ("recipient_user_id", "status");
CREATE INDEX IF NOT EXISTS "platform_notifications_tenant_id_idx" ON clinic_core."platform_notifications" ("tenant_id");

CREATE TABLE IF NOT EXISTS clinic_core."tenant_memberships" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"           UUID NOT NULL REFERENCES clinic_core."users"("id") ON DELETE CASCADE,
  "tenant_id"         UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "tenant_profile_id" UUID,
  "role"              clinic_core."TenantMembershipRole" NOT NULL,
  "is_primary_owner"  BOOLEAN NOT NULL DEFAULT FALSE,
  "status"            clinic_core."TenantMembershipStatus" NOT NULL DEFAULT 'active'::clinic_core."TenantMembershipStatus",
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tenant_memberships_user_id_tenant_id_key" UNIQUE ("user_id", "tenant_id")
);

CREATE INDEX IF NOT EXISTS "tenant_memberships_tenant_status_idx" ON clinic_core."tenant_memberships" ("tenant_id", "status");
CREATE INDEX IF NOT EXISTS "tenant_memberships_user_status_idx" ON clinic_core."tenant_memberships" ("user_id", "status");

CREATE TABLE IF NOT EXISTS clinic_core."tenant_onboarding_history" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "event_type"    TEXT NOT NULL,
  "from_status"   TEXT,
  "to_status"     TEXT,
  "actor_user_id" UUID REFERENCES clinic_core."users"("id") ON DELETE SET NULL,
  "notes"         TEXT,
  "metadata"      JSONB,
  "created_at"    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "tenant_onboarding_history_tenant_created_idx" ON clinic_core."tenant_onboarding_history" ("tenant_id", "created_at" DESC);

-- ----------------------------------------------------------------------------
-- 5. Module C: Subscription Management & Entitlements
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS clinic_core."subscription_plans" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "plan_code"          VARCHAR(64) NOT NULL UNIQUE,
  "name"               TEXT NOT NULL,
  "description"        TEXT,
  "billing_period"     clinic_core."BillingPeriod" NOT NULL,
  "trial_days"         INTEGER NOT NULL DEFAULT 14,
  "default_grace_days" INTEGER NOT NULL DEFAULT 7,
  "price"              DECIMAL(10, 2) NOT NULL,
  "currency"           VARCHAR(8) NOT NULL DEFAULT 'USD',
  "max_users"          INTEGER,
  "max_storage_mb"     INTEGER,
  "max_branches"       INTEGER,
  "max_doctors"        INTEGER,
  "max_appointments"   INTEGER,
  "max_patients"       INTEGER,
  "api_limits"         INTEGER,
  "allowed_modules"    JSONB NOT NULL DEFAULT '[]'::jsonb,
  "is_public"          BOOLEAN NOT NULL DEFAULT TRUE,
  "status"             clinic_core."PlanStatus" NOT NULL DEFAULT 'active'::clinic_core."PlanStatus",
  "display_order"      INTEGER NOT NULL DEFAULT 0,
  "public_notes"       TEXT,
  "internal_notes"     TEXT,
  "created_at"         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"         TIMESTAMPTZ,
  "created_by"         UUID,
  "updated_by"         UUID
);

CREATE INDEX IF NOT EXISTS "subscription_plans_status_deleted_order_idx"
  ON clinic_core."subscription_plans" ("status", "deleted_at", "display_order");

CREATE TABLE IF NOT EXISTS clinic_core."subscription_features" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "plan_id"       UUID NOT NULL REFERENCES clinic_core."subscription_plans"("id") ON DELETE CASCADE,
  "feature_name"  TEXT NOT NULL,
  "is_enabled"    BOOLEAN NOT NULL DEFAULT TRUE,
  "configuration" JSONB,
  CONSTRAINT "subscription_features_plan_id_feature_name_key" UNIQUE ("plan_id", "feature_name")
);

CREATE TABLE IF NOT EXISTS clinic_core."tenant_registrations" (
  "id"                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"               UUID NOT NULL UNIQUE REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "request_ref"             VARCHAR(32) NOT NULL UNIQUE,
  "requested_plan_id"       UUID NOT NULL REFERENCES clinic_core."subscription_plans"("id") ON DELETE RESTRICT,
  "specialty_id"            UUID,
  "applicant_name"          TEXT NOT NULL,
  "applicant_email"         TEXT NOT NULL,
  "applicant_phone"         TEXT,
  "clinic_name"             TEXT NOT NULL,
  "registration_number"     TEXT,
  "country"                 VARCHAR(64),
  "address"                 TEXT,
  "business_info"           JSONB,
  "additional_info_request" TEXT,
  "applicant_response"      TEXT,
  "reviewed_by"             UUID REFERENCES clinic_core."users"("id") ON DELETE SET NULL,
  "reviewed_at"             TIMESTAMPTZ,
  "rejection_reason"        TEXT,
  "created_at"              TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"              TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "tenant_registrations_applicant_email_idx" ON clinic_core."tenant_registrations" ("applicant_email");
CREATE INDEX IF NOT EXISTS "tenant_registrations_requested_plan_id_idx" ON clinic_core."tenant_registrations" ("requested_plan_id");

CREATE TABLE IF NOT EXISTS clinic_core."billing_discounts" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"              VARCHAR(64) NOT NULL UNIQUE,
  "name"              TEXT NOT NULL,
  "discount_type"     clinic_core."DiscountType" NOT NULL,
  "value"             DECIMAL(10, 2) NOT NULL,
  "max_redemptions"   INTEGER,
  "redemptions_count" INTEGER NOT NULL DEFAULT 0,
  "valid_from"        TIMESTAMPTZ,
  "valid_to"          TIMESTAMPTZ,
  "is_active"         BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_discounts_is_active_idx" ON clinic_core."billing_discounts" ("is_active");

CREATE TABLE IF NOT EXISTS clinic_core."tenant_subscriptions" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"         UUID NOT NULL UNIQUE REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "plan_id"           UUID NOT NULL REFERENCES clinic_core."subscription_plans"("id") ON DELETE RESTRICT,
  "status"            clinic_core."SubscriptionStatus" NOT NULL DEFAULT 'pending_approval'::clinic_core."SubscriptionStatus",
  "billing_cycle"     clinic_core."BillingPeriod" NOT NULL,
  "start_date"        TIMESTAMPTZ NOT NULL,
  "end_date"          TIMESTAMPTZ,
  "trial_ends_at"     TIMESTAMPTZ,
  "renewal_date"      TIMESTAMPTZ,
  "activated_at"      TIMESTAMPTZ,
  "cancelled_at"      TIMESTAMPTZ,
  "cancel_reason"     TEXT,
  "grace_period_days" INTEGER NOT NULL DEFAULT 7,
  "price"             DECIMAL(10, 2) NOT NULL,
  "discount_id"       UUID REFERENCES clinic_core."billing_discounts"("id") ON DELETE SET NULL,
  "discount_amount"   DECIMAL(10, 2),
  "tax_rate"          DECIMAL(5, 2),
  "currency"          VARCHAR(8) NOT NULL DEFAULT 'USD',
  "auto_renew"        BOOLEAN NOT NULL DEFAULT TRUE,
  "payment_status"    clinic_core."PlatformPaymentStatus" NOT NULL DEFAULT 'pending'::clinic_core."PlatformPaymentStatus",
  "payment_reference" TEXT,
  "notes"             TEXT,
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by"        UUID,
  "updated_by"        UUID
);

CREATE INDEX IF NOT EXISTS "tenant_subscriptions_plan_id_idx" ON clinic_core."tenant_subscriptions" ("plan_id");
CREATE INDEX IF NOT EXISTS "tenant_subscriptions_status_end_date_idx" ON clinic_core."tenant_subscriptions" ("status", "end_date");

CREATE TABLE IF NOT EXISTS clinic_core."tenant_subscription_history" (
  "id"                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_subscription_id" UUID NOT NULL REFERENCES clinic_core."tenant_subscriptions"("id") ON DELETE CASCADE,
  "action"                 TEXT NOT NULL,
  "previous_data"          JSONB,
  "new_data"               JSONB,
  "changed_by"             UUID,
  "changed_at"             TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "tenant_subscription_history_sub_changed_idx"
  ON clinic_core."tenant_subscription_history" ("tenant_subscription_id", "changed_at" DESC);

CREATE TABLE IF NOT EXISTS clinic_core."tenant_entitlement_overrides" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"  UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "key"        TEXT NOT NULL,
  "value"      JSONB NOT NULL,
  "reason"     TEXT,
  "expires_at" TIMESTAMPTZ,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "tenant_entitlement_overrides_tenant_id_key_key" UNIQUE ("tenant_id", "key")
);

-- ----------------------------------------------------------------------------
-- 6. Module D: Platform Billing, Taxes, Invoices, Payments & Refunds
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS clinic_core."tax_configurations" (
  "id"           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"         TEXT NOT NULL,
  "country"      VARCHAR(64),
  "rate_percent" DECIMAL(5, 2) NOT NULL,
  "is_inclusive" BOOLEAN NOT NULL DEFAULT FALSE,
  "is_default"   BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active"    BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "tax_configurations_active_default_idx" ON clinic_core."tax_configurations" ("is_active", "is_default");

CREATE TABLE IF NOT EXISTS clinic_core."billing_invoices" (
  "id"              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_number"  VARCHAR(64) NOT NULL UNIQUE,
  "tenant_id"       UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE RESTRICT,
  "subscription_id" UUID NOT NULL REFERENCES clinic_core."tenant_subscriptions"("id") ON DELETE RESTRICT,
  "status"          clinic_core."PlatformInvoiceStatus" NOT NULL DEFAULT 'draft'::clinic_core."PlatformInvoiceStatus",
  "subtotal"        DECIMAL(12, 2) NOT NULL,
  "discount_amount" DECIMAL(12, 2) NOT NULL DEFAULT 0,
  "tax_amount"      DECIMAL(12, 2) NOT NULL DEFAULT 0,
  "total_amount"    DECIMAL(12, 2) NOT NULL,
  "amount_paid"     DECIMAL(12, 2) NOT NULL DEFAULT 0,
  "currency"        VARCHAR(8) NOT NULL DEFAULT 'USD',
  "issue_date"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "due_date"        TIMESTAMPTZ NOT NULL,
  "paid_at"         TIMESTAMPTZ,
  "notes"           TEXT,
  "metadata"        JSONB,
  "created_by"      UUID,
  "created_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_invoices_tenant_issue_idx" ON clinic_core."billing_invoices" ("tenant_id", "issue_date" DESC);
CREATE INDEX IF NOT EXISTS "billing_invoices_subscription_id_idx" ON clinic_core."billing_invoices" ("subscription_id");
CREATE INDEX IF NOT EXISTS "billing_invoices_status_due_idx" ON clinic_core."billing_invoices" ("status", "due_date");

CREATE TABLE IF NOT EXISTS clinic_core."billing_invoice_items" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_id"  UUID NOT NULL REFERENCES clinic_core."billing_invoices"("id") ON DELETE CASCADE,
  "description" TEXT NOT NULL,
  "item_type"   TEXT NOT NULL DEFAULT 'subscription',
  "quantity"    INTEGER NOT NULL DEFAULT 1,
  "unit_price"  DECIMAL(12, 2) NOT NULL,
  "total_price" DECIMAL(12, 2) NOT NULL,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_invoice_items_invoice_id_idx" ON clinic_core."billing_invoice_items" ("invoice_id");

CREATE TABLE IF NOT EXISTS clinic_core."billing_payment_methods" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"   UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "method_type" clinic_core."PaymentMethodType" NOT NULL,
  "label"       TEXT NOT NULL,
  "last4"       VARCHAR(4),
  "details"     JSONB,
  "is_default"  BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_payment_methods_tenant_active_idx" ON clinic_core."billing_payment_methods" ("tenant_id", "is_active");

CREATE TABLE IF NOT EXISTS clinic_core."billing_payments" (
  "id"                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_id"        UUID REFERENCES clinic_core."billing_invoices"("id") ON DELETE SET NULL,
  "tenant_id"         UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE RESTRICT,
  "subscription_id"   UUID REFERENCES clinic_core."tenant_subscriptions"("id") ON DELETE SET NULL,
  "payment_method_id" UUID REFERENCES clinic_core."billing_payment_methods"("id") ON DELETE SET NULL,
  "amount"            DECIMAL(12, 2) NOT NULL,
  "currency"          VARCHAR(8) NOT NULL DEFAULT 'USD',
  "status"            clinic_core."PlatformPaymentStatus" NOT NULL DEFAULT 'pending'::clinic_core."PlatformPaymentStatus",
  "transaction_ref"   TEXT,
  "paid_at"           TIMESTAMPTZ,
  "reconciled_at"     TIMESTAMPTZ,
  "reconciled_by"     UUID,
  "notes"             TEXT,
  "created_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_payments_tenant_created_idx" ON clinic_core."billing_payments" ("tenant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "billing_payments_invoice_id_idx" ON clinic_core."billing_payments" ("invoice_id");
CREATE INDEX IF NOT EXISTS "billing_payments_subscription_id_idx" ON clinic_core."billing_payments" ("subscription_id");

CREATE TABLE IF NOT EXISTS clinic_core."billing_refunds" (
  "id"          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "payment_id"  UUID NOT NULL REFERENCES clinic_core."billing_payments"("id") ON DELETE RESTRICT,
  "invoice_id"  UUID REFERENCES clinic_core."billing_invoices"("id") ON DELETE SET NULL,
  "tenant_id"   UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE RESTRICT,
  "amount"      DECIMAL(12, 2) NOT NULL,
  "currency"    VARCHAR(8) NOT NULL DEFAULT 'USD',
  "reason"      TEXT,
  "status"      clinic_core."RefundStatus" NOT NULL DEFAULT 'succeeded'::clinic_core."RefundStatus",
  "refunded_by" UUID,
  "refunded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "billing_refunds_tenant_created_idx" ON clinic_core."billing_refunds" ("tenant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "billing_refunds_payment_id_idx" ON clinic_core."billing_refunds" ("payment_id");

CREATE TABLE IF NOT EXISTS clinic_core."failed_payment_attempts" (
  "id"             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "invoice_id"     UUID REFERENCES clinic_core."billing_invoices"("id") ON DELETE SET NULL,
  "tenant_id"      UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "amount"         DECIMAL(12, 2) NOT NULL,
  "currency"       VARCHAR(8) NOT NULL DEFAULT 'USD',
  "failure_code"   TEXT,
  "failure_reason" TEXT,
  "attempt_number" INTEGER NOT NULL DEFAULT 1,
  "next_retry_at"  TIMESTAMPTZ,
  "created_at"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "failed_payment_attempts_tenant_created_idx" ON clinic_core."failed_payment_attempts" ("tenant_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "failed_payment_attempts_invoice_id_idx" ON clinic_core."failed_payment_attempts" ("invoice_id");

-- ----------------------------------------------------------------------------
-- 7. Module E: Provisioning Queue & Schema Migration Ledger
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS clinic_core."provisioning_jobs" (
  "id"                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"                UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "schema_name"              VARCHAR(63) NOT NULL,
  "job_type"                 clinic_core."ProvisioningJobType" NOT NULL DEFAULT 'initial_provision'::clinic_core."ProvisioningJobType",
  "status"                   clinic_core."ProvisioningJobStatus" NOT NULL DEFAULT 'queued'::clinic_core."ProvisioningJobStatus",
  "target_migration_version" VARCHAR(64),
  "attempt_count"            INTEGER NOT NULL DEFAULT 0,
  "max_attempts"             INTEGER NOT NULL DEFAULT 3,
  "current_step"             VARCHAR(64),
  "locked_by"                VARCHAR(128),
  "locked_at"                TIMESTAMPTZ,
  "started_at"               TIMESTAMPTZ,
  "completed_at"             TIMESTAMPTZ,
  "last_error"               TEXT,
  "created_by"               UUID,
  "created_at"               TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"               TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "provisioning_jobs_status_created_idx" ON clinic_core."provisioning_jobs" ("status", "created_at");
CREATE INDEX IF NOT EXISTS "provisioning_jobs_tenant_created_idx" ON clinic_core."provisioning_jobs" ("tenant_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS clinic_core."provisioning_job_steps" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "job_id"        UUID NOT NULL REFERENCES clinic_core."provisioning_jobs"("id") ON DELETE CASCADE,
  "step_name"     VARCHAR(64) NOT NULL,
  "step_order"    INTEGER NOT NULL,
  "status"        clinic_core."ProvisioningStepStatus" NOT NULL DEFAULT 'pending'::clinic_core."ProvisioningStepStatus",
  "started_at"    TIMESTAMPTZ,
  "completed_at"  TIMESTAMPTZ,
  "duration_ms"   INTEGER,
  "error_message" TEXT,
  "details"       JSONB,
  CONSTRAINT "provisioning_job_steps_job_id_step_name_key" UNIQUE ("job_id", "step_name")
);

CREATE INDEX IF NOT EXISTS "provisioning_job_steps_job_step_order_idx" ON clinic_core."provisioning_job_steps" ("job_id", "step_order");

CREATE TABLE IF NOT EXISTS clinic_core."tenant_migration_versions" (
  "version"     VARCHAR(64) PRIMARY KEY,
  "name"        VARCHAR(255) NOT NULL,
  "checksum"    VARCHAR(64) NOT NULL,
  "is_active"   BOOLEAN NOT NULL DEFAULT TRUE,
  "released_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "notes"       TEXT
);

CREATE TABLE IF NOT EXISTS clinic_core."tenant_applied_migrations" (
  "id"            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id"     UUID NOT NULL REFERENCES clinic_core."tenants"("id") ON DELETE CASCADE,
  "schema_name"   VARCHAR(63) NOT NULL,
  "version"       VARCHAR(64) NOT NULL REFERENCES clinic_core."tenant_migration_versions"("version") ON DELETE RESTRICT,
  "checksum"      VARCHAR(64) NOT NULL,
  "status"        clinic_core."TenantMigrationStatus" NOT NULL DEFAULT 'applying'::clinic_core."TenantMigrationStatus",
  "applied_at"    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "duration_ms"   INTEGER,
  "error_message" TEXT,
  CONSTRAINT "tenant_applied_migrations_tenant_id_version_key" UNIQUE ("tenant_id", "version")
);

CREATE INDEX IF NOT EXISTS "tenant_applied_migrations_version_status_idx" ON clinic_core."tenant_applied_migrations" ("version", "status");

-- ----------------------------------------------------------------------------
-- 8. Secure Schema Name Generator & Safety Triggers
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION clinic_core.generate_tenant_schema_name(
  p_identifier    TEXT,
  p_fallback_code TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_suffix      CONSTANT TEXT := '_clinic_schema';
  v_max_bytes   CONSTANT INTEGER := 63;
  v_reserved    CONSTANT TEXT[] := ARRAY[
    'public', 'clinic_core', 'auth', 'storage', 'realtime', 'vault',
    'cron', 'net', 'pgmq', 'extensions', 'graphql', 'graphql_public',
    'information_schema', 'supabase_functions', 'supabase_migrations'
  ];
  v_raw         TEXT;
  v_base        TEXT;
  v_candidate   TEXT;
  v_suffix_idx  INTEGER := 1;
  v_coll_suffix TEXT;
  v_max_base    INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('clinic_core.generate_tenant_schema_name'));

  v_raw := lower(COALESCE(p_identifier, ''));
  v_base := regexp_replace(v_raw, '[^a-z0-9]+', '_', 'g');
  v_base := regexp_replace(v_base, '_+', '_', 'g');
  v_base := btrim(v_base, '_');

  IF v_base LIKE '%' || v_suffix THEN
    v_base := btrim(left(v_base, length(v_base) - length(v_suffix)), '_');
  END IF;

  IF v_base IS NULL OR v_base = '' THEN
    v_raw := lower(COALESCE(p_fallback_code, ''));
    v_base := btrim(regexp_replace(regexp_replace(v_raw, '[^a-z0-9]+', '_', 'g'), '_+', '_', 'g'), '_');
  END IF;

  IF v_base IS NULL OR v_base = '' THEN
    v_base := 'clinic';
  END IF;

  IF v_base !~ '^[a-z]' THEN
    v_base := 't_' || v_base;
  END IF;

  IF v_base LIKE 'pg\_%' OR v_base LIKE 'supabase\_%' OR v_base LIKE 'clinic\_core\_%' OR v_base = ANY(v_reserved) THEN
    v_base := 't_' || v_base;
  END IF;

  LOOP
    v_coll_suffix := CASE WHEN v_suffix_idx <= 1 THEN '' ELSE '_' || v_suffix_idx::TEXT END;
    v_max_base := v_max_bytes - length(v_suffix) - length(v_coll_suffix);
    v_candidate := btrim(left(v_base, v_max_base), '_');
    IF v_candidate = '' THEN
      v_candidate := 'clinic';
    END IF;
    v_candidate := v_candidate || v_coll_suffix || v_suffix;

    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM clinic_core."tenants" t WHERE t."schema_name" = v_candidate
    ) AND NOT EXISTS (
      SELECT 1 FROM information_schema.schemata s WHERE s.schema_name = v_candidate
    );

    v_suffix_idx := v_suffix_idx + 1;
    IF v_suffix_idx > 9999 THEN
      RAISE EXCEPTION 'Unable to allocate unique tenant schema name for base %', v_base;
    END IF;
  END LOOP;

  RETURN v_candidate;
END;
$$;

CREATE OR REPLACE FUNCTION clinic_core.enforce_immutable_tenant_schema_name()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."provisioning_status" = 'completed'::clinic_core."TenantProvisioningStatus"
     AND NEW."schema_name" IS DISTINCT FROM OLD."schema_name"
     AND COALESCE(current_setting('app.allow_audited_schema_rename', TRUE), '') <> 'true'
  THEN
    RAISE EXCEPTION 'Tenant schema_name is immutable after provisioning (% -> %)', OLD."schema_name", NEW."schema_name";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenants_immutable_schema_name ON clinic_core."tenants";
CREATE TRIGGER trg_tenants_immutable_schema_name
  BEFORE UPDATE ON clinic_core."tenants"
  FOR EACH ROW EXECUTE FUNCTION clinic_core.enforce_immutable_tenant_schema_name();

CREATE OR REPLACE FUNCTION clinic_core.prevent_platform_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Platform audit logs are append-only and cannot be updated or deleted.';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_platform_audit_mutation ON clinic_core."platform_audit_logs";
CREATE TRIGGER trg_prevent_platform_audit_mutation
  BEFORE UPDATE OR DELETE ON clinic_core."platform_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION clinic_core.prevent_platform_audit_mutation();

CREATE OR REPLACE FUNCTION clinic_core.prevent_billing_invoice_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Platform billing invoices cannot be deleted. Issue a void or credit refund instead.';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_billing_invoice_delete ON clinic_core."billing_invoices";
CREATE TRIGGER trg_prevent_billing_invoice_delete
  BEFORE DELETE ON clinic_core."billing_invoices"
  FOR EACH ROW EXECUTE FUNCTION clinic_core.prevent_billing_invoice_delete();

-- updated_at triggers across mutable clinic_core tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'users', 'permission_categories', 'permission_groups', 'permissions',
    'platform_roles', 'platform_role_permissions', 'platform_user_roles',
    'platform_settings', 'platform_notifications', 'tenants',
    'tenant_registrations', 'tenant_memberships', 'subscription_plans',
    'billing_discounts', 'tenant_subscriptions', 'tenant_entitlement_overrides',
    'tax_configurations', 'billing_invoices', 'billing_payment_methods',
    'billing_payments', 'provisioning_jobs'
  ]
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I ON clinic_core.%I; CREATE TRIGGER %I BEFORE UPDATE ON clinic_core.%I FOR EACH ROW EXECUTE FUNCTION clinic_core.set_updated_at();',
      'trg_' || tbl || '_updated_at', tbl, 'trg_' || tbl || '_updated_at', tbl
    );
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 9. Defense-in-Depth RLS & Strict Privilege Lockdown
-- ----------------------------------------------------------------------------

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'clinic_core'
  LOOP
    EXECUTE format('ALTER TABLE clinic_core.%I ENABLE ROW LEVEL SECURITY;', r.tablename);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA clinic_core FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA clinic_core FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA clinic_core FROM PUBLIC, anon, authenticated;
