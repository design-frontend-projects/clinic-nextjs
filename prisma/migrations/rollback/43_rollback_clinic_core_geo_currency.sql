-- ============================================================================
-- ROLLBACK SCRIPT: 43_rollback_clinic_core_geo_currency.sql
-- Reverts Module F (currencies, countries, cities), additive foreign keys,
-- consistency triggers, and reference_data permissions from clinic_core while
-- preserving all pre-existing clinic_core data and legacy string columns.
-- ============================================================================

-- 1. Drop billing currency foreign keys
DO $$
DECLARE
  tbl TEXT;
  fk_name TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'subscription_plans',
    'tenant_subscriptions',
    'billing_invoices',
    'billing_payments',
    'billing_refunds',
    'failed_payment_attempts'
  ]
  LOOP
    fk_name := tbl || '_currency_fkey';
    EXECUTE format(
      'ALTER TABLE clinic_core.%I DROP CONSTRAINT IF EXISTS %I;',
      tbl, fk_name
    );
  END LOOP;
END $$;

-- 2. Drop consistency triggers & helper function
DROP TRIGGER IF EXISTS trg_tenants_city_matches_country ON clinic_core."tenants";
DROP TRIGGER IF EXISTS trg_tenant_registrations_city_matches_country ON clinic_core."tenant_registrations";
DROP FUNCTION IF EXISTS clinic_core.enforce_city_matches_country();

-- 3. Drop additive columns on existing clinic_core tables
ALTER TABLE clinic_core."tenants"
  DROP COLUMN IF EXISTS "default_currency_id",
  DROP COLUMN IF EXISTS "city_id",
  DROP COLUMN IF EXISTS "country_id";

ALTER TABLE clinic_core."tenant_registrations"
  DROP COLUMN IF EXISTS "city_id",
  DROP COLUMN IF EXISTS "country_id";

ALTER TABLE clinic_core."tax_configurations"
  DROP COLUMN IF EXISTS "country_id";

-- 4. Remove Module F RBAC permissions
DELETE FROM clinic_core."permissions"
WHERE "name" IN ('platform.reference_data.view', 'platform.reference_data.manage');

-- 5. Drop Module F tables & enum
DROP TABLE IF EXISTS clinic_core."cities";
DROP TABLE IF EXISTS clinic_core."countries";
DROP TABLE IF EXISTS clinic_core."currencies";
DROP TYPE IF EXISTS clinic_core."CurrencySymbolPosition";
