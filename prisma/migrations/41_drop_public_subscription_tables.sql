-- ============================================================================
-- 41_drop_public_subscription_tables.sql
-- Completes the cutover of plans, features, tenant requests, subscriptions,
-- subscription history, and platform payment records to `clinic_core` by:
--   1. Running a final idempotent backfill guard into `clinic_core.*`
--   2. Dropping the legacy `n8n-account-creation` trigger on public.tenant_subscriptions
--   3. Dropping legacy `public` subscription & payment_records tables in FK order
--   4. Dropping orphaned `public` subscription enums and sequence
--      (strictly preserving `public."PaymentStatus"` used by `public.payments`)
--   5. Dropping legacy request/subscription columns on `public.clinics`
-- ============================================================================

-- 1. Final idempotent safety backfill into clinic_core (only if legacy tables exist)
DO $$
BEGIN
  IF to_regclass('public.subscription_plans') IS NOT NULL THEN
    INSERT INTO clinic_core."subscription_plans" (
      "id", "plan_code", "name", "description", "billing_period", "trial_days",
      "default_grace_days", "price", "currency", "max_users", "max_storage_mb",
      "max_branches", "max_doctors", "max_appointments", "max_patients", "api_limits",
      "is_public", "status", "display_order", "public_notes", "internal_notes",
      "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
    )
    SELECT
      sp."id",
      COALESCE(NULLIF(btrim(regexp_replace(lower(sp."name"), '[^a-z0-9]+', '_', 'g'), '_'), ''), 'plan')
        || '_' || left(sp."id"::TEXT, 8),
      sp."name",
      sp."description",
      sp."billing_period"::TEXT::clinic_core."BillingPeriod",
      sp."trial_days",
      7,
      sp."price",
      sp."currency",
      sp."max_users",
      sp."max_storage_mb",
      sp."max_branches",
      sp."max_doctors",
      sp."max_appointments",
      sp."max_patients",
      sp."api_limits",
      TRUE,
      sp."status"::TEXT::clinic_core."PlanStatus",
      sp."display_order",
      sp."public_notes",
      sp."internal_notes",
      sp."created_at",
      sp."updated_at",
      sp."deleted_at",
      sp."created_by",
      sp."updated_by"
    FROM public."subscription_plans" sp
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  IF to_regclass('public.subscription_features') IS NOT NULL THEN
    INSERT INTO clinic_core."subscription_features" (
      "id", "plan_id", "feature_name", "is_enabled", "configuration"
    )
    SELECT
      sf."id",
      sf."plan_id",
      sf."feature_name",
      sf."is_enabled",
      sf."configuration"
    FROM public."subscription_features" sf
    JOIN clinic_core."subscription_plans" sp ON sp."id" = sf."plan_id"
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  IF to_regclass('public.tenant_subscriptions') IS NOT NULL THEN
    INSERT INTO clinic_core."tenant_subscriptions" (
      "id", "tenant_id", "plan_id", "status", "billing_cycle", "start_date", "end_date",
      "renewal_date", "activated_at", "grace_period_days", "price", "discount_amount",
      "currency", "payment_status", "payment_reference", "notes",
      "created_at", "updated_at", "created_by", "updated_by"
    )
    SELECT
      ts."id",
      t."id",
      ts."plan_id",
      ts."status"::TEXT::clinic_core."SubscriptionStatus",
      ts."billing_cycle"::TEXT::clinic_core."BillingPeriod",
      ts."start_date",
      ts."end_date",
      ts."renewal_date",
      ts."activated_at",
      ts."grace_period_days",
      ts."price",
      ts."discount",
      ts."currency",
      CASE ts."payment_status"::TEXT
        WHEN 'paid' THEN 'succeeded'::clinic_core."PlatformPaymentStatus"
        WHEN 'refunded' THEN 'refunded'::clinic_core."PlatformPaymentStatus"
        ELSE 'pending'::clinic_core."PlatformPaymentStatus"
      END,
      ts."payment_reference",
      ts."notes",
      ts."created_at",
      ts."updated_at",
      ts."created_by",
      ts."updated_by"
    FROM public."tenant_subscriptions" ts
    JOIN clinic_core."users" u ON u."auth_user_id" = ts."tenant_id"
    JOIN clinic_core."tenants" t ON t."owner_user_id" = u."id"
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  IF to_regclass('public.tenant_subscription_history') IS NOT NULL THEN
    INSERT INTO clinic_core."tenant_subscription_history" (
      "id", "tenant_subscription_id", "action", "previous_data", "new_data", "changed_by", "changed_at"
    )
    SELECT
      h."id",
      h."tenant_subscription_id",
      h."action",
      h."previous_data",
      h."new_data",
      h."changed_by",
      h."changed_at"
    FROM public."tenant_subscription_history" h
    JOIN clinic_core."tenant_subscriptions" ts ON ts."id" = h."tenant_subscription_id"
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  IF to_regclass('public.payment_records') IS NOT NULL THEN
    INSERT INTO clinic_core."billing_payments" (
      "id", "tenant_id", "subscription_id", "amount", "currency", "status",
      "transaction_ref", "paid_at", "notes", "created_at"
    )
    SELECT
      pr."id",
      ts."tenant_id",
      ts."id",
      pr."amount",
      pr."currency",
      CASE pr."status"::TEXT
        WHEN 'paid' THEN 'succeeded'::clinic_core."PlatformPaymentStatus"
        WHEN 'refunded' THEN 'refunded'::clinic_core."PlatformPaymentStatus"
        ELSE 'pending'::clinic_core."PlatformPaymentStatus"
      END,
      pr."reference",
      pr."payment_date",
      pr."notes",
      pr."payment_date"
    FROM public."payment_records" pr
    JOIN clinic_core."tenant_subscriptions" ts ON ts."id" = pr."tenant_subscription_id"
    ON CONFLICT ("id") DO NOTHING;
  END IF;
END $$;

-- 2. Drop legacy webhook trigger on public.tenant_subscriptions
DO $$
BEGIN
  IF to_regclass('public.tenant_subscriptions') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS "n8n-account-creation" ON public."tenant_subscriptions";
  END IF;
END $$;

-- 3. Drop legacy subscription & platform payment tables in FK dependency order
DROP TABLE IF EXISTS public."tenant_subscription_history";
DROP TABLE IF EXISTS public."payment_records";
DROP TABLE IF EXISTS public."tenant_subscriptions";
DROP TABLE IF EXISTS public."subscription_features";
DROP TABLE IF EXISTS public."subscription_plans";

-- 4. Drop orphaned sequence & enums (keeping public."PaymentStatus" for public.payments)
DROP SEQUENCE IF EXISTS public.tenant_request_ref_seq;
DROP TYPE IF EXISTS public."SubscriptionStatus";
DROP TYPE IF EXISTS public."PlanStatus";
DROP TYPE IF EXISTS public."BillingPeriod";

-- 5. Clean up legacy tenant-request & subscription columns on public.clinics
ALTER TABLE public."clinics"
  DROP CONSTRAINT IF EXISTS "clinics_reviewed_by_fkey",
  DROP CONSTRAINT IF EXISTS "clinics_request_ref_key";

ALTER TABLE public."clinics"
  DROP COLUMN IF EXISTS "request_ref",
  DROP COLUMN IF EXISTS "reviewed_by",
  DROP COLUMN IF EXISTS "reviewed_at",
  DROP COLUMN IF EXISTS "rejection_reason",
  DROP COLUMN IF EXISTS "subscription_plan";
