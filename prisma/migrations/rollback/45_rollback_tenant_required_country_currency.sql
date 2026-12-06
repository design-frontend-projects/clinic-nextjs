-- ============================================================================
-- 45_rollback_tenant_required_country_currency.sql
-- Rollback for 45_tenant_required_country_currency.sql
-- ============================================================================

BEGIN;

ALTER TABLE clinic_core."tenants"
  ADD COLUMN IF NOT EXISTS "country" VARCHAR(64);

ALTER TABLE clinic_core."tenant_registrations"
  ADD COLUMN IF NOT EXISTS "country" VARCHAR(64);

UPDATE clinic_core."tenants" t
SET "country" = c."iso2"
FROM clinic_core."countries" c
WHERE t."country_id" = c."id"
  AND t."country" IS NULL;

UPDATE clinic_core."tenant_registrations" tr
SET "country" = c."iso2"
FROM clinic_core."countries" c
WHERE tr."country_id" = c."id"
  AND tr."country" IS NULL;

ALTER TABLE clinic_core."tenants"
  ALTER COLUMN "country_id" DROP NOT NULL,
  ALTER COLUMN "default_currency_id" DROP NOT NULL;

ALTER TABLE clinic_core."tenant_registrations"
  ALTER COLUMN "country_id" DROP NOT NULL,
  ALTER COLUMN "default_currency_id" DROP NOT NULL;

ALTER TABLE clinic_core."tenants"
  DROP CONSTRAINT IF EXISTS "tenants_country_id_fkey",
  ADD CONSTRAINT "tenants_country_id_fkey"
    FOREIGN KEY ("country_id") REFERENCES clinic_core."countries"("id") ON DELETE SET NULL;

ALTER TABLE clinic_core."tenants"
  DROP CONSTRAINT IF EXISTS "tenants_default_currency_id_fkey",
  ADD CONSTRAINT "tenants_default_currency_id_fkey"
    FOREIGN KEY ("default_currency_id") REFERENCES clinic_core."currencies"("id") ON DELETE SET NULL;

ALTER TABLE clinic_core."tenant_registrations"
  DROP CONSTRAINT IF EXISTS "tenant_registrations_country_id_fkey",
  ADD CONSTRAINT "tenant_registrations_country_id_fkey"
    FOREIGN KEY ("country_id") REFERENCES clinic_core."countries"("id") ON DELETE SET NULL;

ALTER TABLE clinic_core."tenant_registrations"
  DROP CONSTRAINT IF EXISTS "tenant_registrations_default_currency_id_fkey";

DROP INDEX IF EXISTS clinic_core."tenant_registrations_default_currency_id_idx";

ALTER TABLE clinic_core."tenant_registrations"
  DROP COLUMN IF EXISTS "default_currency_id";

COMMIT;
