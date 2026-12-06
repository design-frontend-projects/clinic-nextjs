-- ============================================================================
-- 45_tenant_required_country_currency.sql
-- Require country_id & default_currency_id on tenants and tenant_registrations
-- and remove legacy text `country` column from both tables.
-- ============================================================================

BEGIN;

-- 1. Add default_currency_id to clinic_core.tenant_registrations if missing
ALTER TABLE clinic_core."tenant_registrations"
  ADD COLUMN IF NOT EXISTS "default_currency_id" UUID;

CREATE INDEX IF NOT EXISTS "tenant_registrations_default_currency_id_idx"
  ON clinic_core."tenant_registrations" ("default_currency_id");

-- 2. Backfill clinic_core.tenants.country_id
-- 2a. From city_id -> cities.country_id
UPDATE clinic_core."tenants" t
SET "country_id" = ci."country_id"
FROM clinic_core."cities" ci
WHERE t."country_id" IS NULL
  AND t."city_id" IS NOT NULL
  AND ci."id" = t."city_id";

-- 2b. From legacy country text column (if it still exists)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'clinic_core'
      AND table_name = 'tenants'
      AND column_name = 'country'
  ) THEN
    EXECUTE '
      UPDATE clinic_core."tenants" t
      SET "country_id" = c."id"
      FROM clinic_core."countries" c
      WHERE t."country_id" IS NULL
        AND t."country" IS NOT NULL
        AND (
          upper(btrim(t."country")) = c."iso2"
          OR upper(btrim(t."country")) = c."iso3"
          OR lower(btrim(t."country")) = lower(c."name")
          OR btrim(t."country") = c."name_ar"
        )
    ';
  END IF;
END $$;

-- 2c. Fallback any remaining NULL tenants.country_id to EG (or first active country)
UPDATE clinic_core."tenants" t
SET "country_id" = COALESCE(
  (SELECT c."id" FROM clinic_core."countries" c WHERE c."iso2" = 'EG' AND c."deleted_at" IS NULL LIMIT 1),
  (SELECT c."id" FROM clinic_core."countries" c WHERE c."deleted_at" IS NULL ORDER BY c."display_order" ASC, c."name" ASC LIMIT 1)
)
WHERE t."country_id" IS NULL;

-- 3. Backfill clinic_core.tenants.default_currency_id
-- 3a. From country's default_currency_id
UPDATE clinic_core."tenants" t
SET "default_currency_id" = c."default_currency_id"
FROM clinic_core."countries" c
WHERE t."default_currency_id" IS NULL
  AND t."country_id" = c."id"
  AND c."default_currency_id" IS NOT NULL;

-- 3b. From tenant_subscriptions.currency
UPDATE clinic_core."tenants" t
SET "default_currency_id" = cur."id"
FROM clinic_core."tenant_subscriptions" ts
JOIN clinic_core."currencies" cur ON cur."code" = ts."currency"
WHERE t."default_currency_id" IS NULL
  AND ts."tenant_id" = t."id";

-- 3c. Fallback any remaining NULL tenants.default_currency_id to platform default currency
UPDATE clinic_core."tenants" t
SET "default_currency_id" = COALESCE(
  (SELECT cur."id" FROM clinic_core."currencies" cur WHERE cur."is_default" = TRUE AND cur."deleted_at" IS NULL LIMIT 1),
  (SELECT cur."id" FROM clinic_core."currencies" cur WHERE cur."deleted_at" IS NULL ORDER BY cur."display_order" ASC, cur."code" ASC LIMIT 1)
)
WHERE t."default_currency_id" IS NULL;

-- 4. Backfill clinic_core.tenant_registrations.country_id
-- 4a. From city_id -> cities.country_id
UPDATE clinic_core."tenant_registrations" tr
SET "country_id" = ci."country_id"
FROM clinic_core."cities" ci
WHERE tr."country_id" IS NULL
  AND tr."city_id" IS NOT NULL
  AND ci."id" = tr."city_id";

-- 4b. From legacy country text column (if it still exists)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'clinic_core'
      AND table_name = 'tenant_registrations'
      AND column_name = 'country'
  ) THEN
    EXECUTE '
      UPDATE clinic_core."tenant_registrations" tr
      SET "country_id" = c."id"
      FROM clinic_core."countries" c
      WHERE tr."country_id" IS NULL
        AND tr."country" IS NOT NULL
        AND (
          upper(btrim(tr."country")) = c."iso2"
          OR upper(btrim(tr."country")) = c."iso3"
          OR lower(btrim(tr."country")) = lower(c."name")
          OR btrim(tr."country") = c."name_ar"
        )
    ';
  END IF;
END $$;

-- 4c. From parent tenants.country_id or EG fallback
UPDATE clinic_core."tenant_registrations" tr
SET "country_id" = COALESCE(
  (SELECT t."country_id" FROM clinic_core."tenants" t WHERE t."id" = tr."tenant_id"),
  (SELECT c."id" FROM clinic_core."countries" c WHERE c."iso2" = 'EG' AND c."deleted_at" IS NULL LIMIT 1),
  (SELECT c."id" FROM clinic_core."countries" c WHERE c."deleted_at" IS NULL ORDER BY c."display_order" ASC, c."name" ASC LIMIT 1)
)
WHERE tr."country_id" IS NULL;

-- 5. Backfill clinic_core.tenant_registrations.default_currency_id
UPDATE clinic_core."tenant_registrations" tr
SET "default_currency_id" = COALESCE(
  (SELECT t."default_currency_id" FROM clinic_core."tenants" t WHERE t."id" = tr."tenant_id"),
  (SELECT c."default_currency_id" FROM clinic_core."countries" c WHERE c."id" = tr."country_id"),
  (SELECT cur."id" FROM clinic_core."currencies" cur WHERE cur."is_default" = TRUE AND cur."deleted_at" IS NULL LIMIT 1),
  (SELECT cur."id" FROM clinic_core."currencies" cur WHERE cur."deleted_at" IS NULL ORDER BY cur."display_order" ASC, cur."code" ASC LIMIT 1)
)
WHERE tr."default_currency_id" IS NULL;

-- 6. Update Foreign Keys to ON DELETE RESTRICT
ALTER TABLE clinic_core."tenants"
  DROP CONSTRAINT IF EXISTS "tenants_country_id_fkey",
  ADD CONSTRAINT "tenants_country_id_fkey"
    FOREIGN KEY ("country_id") REFERENCES clinic_core."countries"("id") ON DELETE RESTRICT;

ALTER TABLE clinic_core."tenants"
  DROP CONSTRAINT IF EXISTS "tenants_default_currency_id_fkey",
  ADD CONSTRAINT "tenants_default_currency_id_fkey"
    FOREIGN KEY ("default_currency_id") REFERENCES clinic_core."currencies"("id") ON DELETE RESTRICT;

ALTER TABLE clinic_core."tenant_registrations"
  DROP CONSTRAINT IF EXISTS "tenant_registrations_country_id_fkey",
  ADD CONSTRAINT "tenant_registrations_country_id_fkey"
    FOREIGN KEY ("country_id") REFERENCES clinic_core."countries"("id") ON DELETE RESTRICT;

ALTER TABLE clinic_core."tenant_registrations"
  DROP CONSTRAINT IF EXISTS "tenant_registrations_default_currency_id_fkey",
  ADD CONSTRAINT "tenant_registrations_default_currency_id_fkey"
    FOREIGN KEY ("default_currency_id") REFERENCES clinic_core."currencies"("id") ON DELETE RESTRICT;

-- 7. Enforce NOT NULL on country_id and default_currency_id
ALTER TABLE clinic_core."tenants"
  ALTER COLUMN "country_id" SET NOT NULL,
  ALTER COLUMN "default_currency_id" SET NOT NULL;

ALTER TABLE clinic_core."tenant_registrations"
  ALTER COLUMN "country_id" SET NOT NULL,
  ALTER COLUMN "default_currency_id" SET NOT NULL;

-- 8. Drop legacy text country column from tenants & tenant_registrations
ALTER TABLE clinic_core."tenants" DROP COLUMN IF EXISTS "country";
ALTER TABLE clinic_core."tenant_registrations" DROP COLUMN IF EXISTS "country";

COMMIT;
