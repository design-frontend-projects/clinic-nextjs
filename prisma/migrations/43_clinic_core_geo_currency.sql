-- ============================================================================
-- 43_clinic_core_geo_currency.sql
-- Module F: Global Reference Data (Currencies, Countries & Cities with lat/long)
--
-- Features:
--   - ISO-4217 `clinic_core.currencies` with formatting metadata & single-default
--     partial unique index
--   - ISO-3166 `clinic_core.countries` with bilingual names, dial codes & center coords
--   - `clinic_core.cities` with required lat/long DECIMAL(9,6) & range CHECKs
--   - Non-breaking additive nullable FKs on `tenants`, `tenant_registrations`,
--     and `tax_configurations`
--   - Consistency trigger `enforce_city_matches_country()`
--   - updated_at triggers, defense-in-depth RLS & strict privilege lockdown
-- ============================================================================

-- 1. Enum Types
DO $$ BEGIN
  CREATE TYPE clinic_core."CurrencySymbolPosition" AS ENUM ('before', 'after');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 2. Module F Tables
CREATE TABLE IF NOT EXISTS clinic_core."currencies" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"                VARCHAR(3) NOT NULL UNIQUE CHECK ("code" ~ '^[A-Z]{3}$'),
  "numeric_code"        VARCHAR(3) UNIQUE CHECK ("numeric_code" IS NULL OR "numeric_code" ~ '^[0-9]{3}$'),
  "name"                TEXT NOT NULL,
  "name_ar"             TEXT NOT NULL,
  "symbol"              VARCHAR(16) NOT NULL,
  "symbol_ar"           VARCHAR(16),
  "symbol_position"     clinic_core."CurrencySymbolPosition" NOT NULL DEFAULT 'before'::clinic_core."CurrencySymbolPosition",
  "decimal_digits"      SMALLINT NOT NULL DEFAULT 2 CHECK ("decimal_digits" BETWEEN 0 AND 4),
  "thousands_separator" VARCHAR(4) NOT NULL DEFAULT ',',
  "decimal_separator"   VARCHAR(4) NOT NULL DEFAULT '.',
  "is_default"          BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active"           BOOLEAN NOT NULL DEFAULT TRUE,
  "display_order"       INTEGER NOT NULL DEFAULT 0,
  "created_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"          TIMESTAMPTZ,
  "created_by"          UUID,
  "updated_by"          UUID
);

CREATE UNIQUE INDEX IF NOT EXISTS "currencies_single_default_uq"
  ON clinic_core."currencies" ("is_default")
  WHERE "is_default" = TRUE AND "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "currencies_active_order_idx"
  ON clinic_core."currencies" ("is_active", "deleted_at", "display_order", "code");

CREATE TABLE IF NOT EXISTS clinic_core."countries" (
  "id"                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "iso2"                VARCHAR(2) NOT NULL UNIQUE CHECK ("iso2" ~ '^[A-Z]{2}$'),
  "iso3"                VARCHAR(3) NOT NULL UNIQUE CHECK ("iso3" ~ '^[A-Z]{3}$'),
  "numeric_code"        VARCHAR(3) UNIQUE CHECK ("numeric_code" IS NULL OR "numeric_code" ~ '^[0-9]{3}$'),
  "name"                TEXT NOT NULL,
  "name_ar"             TEXT NOT NULL,
  "native_name"         TEXT,
  "phone_code"          VARCHAR(16) NOT NULL CHECK ("phone_code" ~ '^\+[0-9]{1,7}$'),
  "flag_emoji"          VARCHAR(16),
  "region"              VARCHAR(64),
  "subregion"           VARCHAR(64),
  "default_currency_id" UUID REFERENCES clinic_core."currencies"("id") ON DELETE SET NULL,
  "default_timezone"    VARCHAR(64),
  "latitude"            DECIMAL(9, 6) CHECK ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90)),
  "longitude"           DECIMAL(9, 6) CHECK ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180)),
  "is_active"           BOOLEAN NOT NULL DEFAULT TRUE,
  "display_order"       INTEGER NOT NULL DEFAULT 0,
  "created_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"          TIMESTAMPTZ,
  "created_by"          UUID,
  "updated_by"          UUID
);

CREATE INDEX IF NOT EXISTS "countries_active_order_idx"
  ON clinic_core."countries" ("is_active", "deleted_at", "display_order", "name");

CREATE INDEX IF NOT EXISTS "countries_default_currency_idx"
  ON clinic_core."countries" ("default_currency_id");

CREATE INDEX IF NOT EXISTS "countries_region_idx"
  ON clinic_core."countries" ("region", "subregion");

CREATE TABLE IF NOT EXISTS clinic_core."cities" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "country_id"         UUID NOT NULL REFERENCES clinic_core."countries"("id") ON DELETE RESTRICT,
  "slug"               VARCHAR(128) NOT NULL CHECK ("slug" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  "name"               TEXT NOT NULL,
  "name_ar"            TEXT NOT NULL,
  "state_region"       VARCHAR(128),
  "state_region_ar"    VARCHAR(128),
  "latitude"           DECIMAL(9, 6) NOT NULL CHECK ("latitude" >= -90 AND "latitude" <= 90),
  "longitude"          DECIMAL(9, 6) NOT NULL CHECK ("longitude" >= -180 AND "longitude" <= 180),
  "timezone"           VARCHAR(64),
  "postal_code_prefix" VARCHAR(16),
  "is_capital"         BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active"          BOOLEAN NOT NULL DEFAULT TRUE,
  "display_order"      INTEGER NOT NULL DEFAULT 0,
  "created_at"         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at"         TIMESTAMPTZ,
  "created_by"         UUID,
  "updated_by"         UUID,
  CONSTRAINT "cities_country_id_slug_key" UNIQUE ("country_id", "slug")
);

CREATE INDEX IF NOT EXISTS "cities_country_active_order_idx"
  ON clinic_core."cities" ("country_id", "is_active", "deleted_at", "display_order", "name");

CREATE INDEX IF NOT EXISTS "cities_lat_lng_idx"
  ON clinic_core."cities" ("latitude", "longitude");

CREATE INDEX IF NOT EXISTS "cities_country_capital_idx"
  ON clinic_core."cities" ("country_id")
  WHERE "is_capital" = TRUE;

-- 3. Non-Breaking Additive Foreign Keys on Existing clinic_core Tables
ALTER TABLE clinic_core."tenants"
  ADD COLUMN IF NOT EXISTS "country_id" UUID REFERENCES clinic_core."countries"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "city_id" UUID REFERENCES clinic_core."cities"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "default_currency_id" UUID REFERENCES clinic_core."currencies"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "tenants_country_id_idx"
  ON clinic_core."tenants" ("country_id");
CREATE INDEX IF NOT EXISTS "tenants_city_id_idx"
  ON clinic_core."tenants" ("city_id");
CREATE INDEX IF NOT EXISTS "tenants_default_currency_id_idx"
  ON clinic_core."tenants" ("default_currency_id");

ALTER TABLE clinic_core."tenant_registrations"
  ADD COLUMN IF NOT EXISTS "country_id" UUID REFERENCES clinic_core."countries"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "city_id" UUID REFERENCES clinic_core."cities"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "tenant_registrations_country_id_idx"
  ON clinic_core."tenant_registrations" ("country_id");
CREATE INDEX IF NOT EXISTS "tenant_registrations_city_id_idx"
  ON clinic_core."tenant_registrations" ("city_id");

ALTER TABLE clinic_core."tax_configurations"
  ADD COLUMN IF NOT EXISTS "country_id" UUID REFERENCES clinic_core."countries"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "tax_configurations_country_id_idx"
  ON clinic_core."tax_configurations" ("country_id");

-- 4. Consistency Trigger: City Must Belong to Selected Country
CREATE OR REPLACE FUNCTION clinic_core.enforce_city_matches_country()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_city_country_id UUID;
BEGIN
  IF NEW."city_id" IS NOT NULL THEN
    SELECT c."country_id"
      INTO v_city_country_id
    FROM clinic_core."cities" c
    WHERE c."id" = NEW."city_id";

    IF v_city_country_id IS NULL THEN
      RAISE EXCEPTION 'City % does not exist', NEW."city_id";
    END IF;

    IF NEW."country_id" IS NULL THEN
      NEW."country_id" := v_city_country_id;
    ELSIF NEW."country_id" <> v_city_country_id THEN
      RAISE EXCEPTION 'City % does not belong to country %', NEW."city_id", NEW."country_id";
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenants_city_matches_country ON clinic_core."tenants";
CREATE TRIGGER trg_tenants_city_matches_country
  BEFORE INSERT OR UPDATE ON clinic_core."tenants"
  FOR EACH ROW EXECUTE FUNCTION clinic_core.enforce_city_matches_country();

DROP TRIGGER IF EXISTS trg_tenant_registrations_city_matches_country ON clinic_core."tenant_registrations";
CREATE TRIGGER trg_tenant_registrations_city_matches_country
  BEFORE INSERT OR UPDATE ON clinic_core."tenant_registrations"
  FOR EACH ROW EXECUTE FUNCTION clinic_core.enforce_city_matches_country();

-- 5. updated_at Triggers on Module F Tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['currencies', 'countries', 'cities']
  LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I ON clinic_core.%I; CREATE TRIGGER %I BEFORE UPDATE ON clinic_core.%I FOR EACH ROW EXECUTE FUNCTION clinic_core.set_updated_at();',
      'trg_' || tbl || '_updated_at', tbl, 'trg_' || tbl || '_updated_at', tbl
    );
  END LOOP;
END $$;

-- 6. Defense-in-Depth RLS & Strict Privilege Lockdown
ALTER TABLE clinic_core."currencies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_core."countries"  ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_core."cities"     ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA clinic_core FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA clinic_core FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA clinic_core FROM PUBLIC, anon, authenticated;
