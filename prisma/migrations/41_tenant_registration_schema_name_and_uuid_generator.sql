-- ============================================================================
-- 41_tenant_registration_schema_name_and_uuid_generator.sql
-- 1. Adds nullable unique `schema_name` to `clinic_core.tenant_registrations`
--    and keeps it automatically synchronized with `clinic_core.tenants.schema_name`.
-- 2. Updates `clinic_core.generate_tenant_schema_name(...)` to generate
--    `{tenant_slug}_{clinic_slug}_{uuid8}_clinic_schema` (deduplicated when
--    tenant and clinic names match, strictly <= 63 bytes).
-- ============================================================================

ALTER TABLE clinic_core."tenant_registrations"
  ADD COLUMN IF NOT EXISTS "schema_name" VARCHAR(63);

CREATE UNIQUE INDEX IF NOT EXISTS "tenant_registrations_schema_name_key"
  ON clinic_core."tenant_registrations" ("schema_name")
  WHERE "schema_name" IS NOT NULL;

UPDATE clinic_core."tenant_registrations" tr
   SET "schema_name" = t."schema_name"
  FROM clinic_core."tenants" t
 WHERE tr."tenant_id" = t."id"
   AND t."schema_name" IS NOT NULL
   AND tr."schema_name" IS DISTINCT FROM t."schema_name";

CREATE OR REPLACE FUNCTION clinic_core.sync_tenant_schema_name_to_registration()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."schema_name" IS NOT NULL THEN
    UPDATE clinic_core."tenant_registrations"
       SET "schema_name" = NEW."schema_name"
     WHERE "tenant_id" = NEW."id"
       AND "schema_name" IS DISTINCT FROM NEW."schema_name";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_tenant_schema_name_to_registration ON clinic_core."tenants";
CREATE TRIGGER trg_sync_tenant_schema_name_to_registration
  AFTER INSERT OR UPDATE OF "schema_name" ON clinic_core."tenants"
  FOR EACH ROW EXECUTE FUNCTION clinic_core.sync_tenant_schema_name_to_registration();

DROP FUNCTION IF EXISTS clinic_core.generate_tenant_schema_name(TEXT, TEXT);

CREATE OR REPLACE FUNCTION clinic_core.generate_tenant_schema_name(
  p_tenant_name   TEXT,
  p_clinic_name   TEXT DEFAULT NULL,
  p_fallback_code TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_suffix      CONSTANT TEXT := '_clinic_schema';
  v_max_bytes   CONSTANT INTEGER := 63;
  v_uuid_len    CONSTANT INTEGER := 8;
  v_reserved    CONSTANT TEXT[] := ARRAY[
    'public', 'clinic_core', 'auth', 'storage', 'realtime', 'vault',
    'cron', 'net', 'pgmq', 'extensions', 'graphql', 'graphql_public',
    'information_schema', 'supabase_functions', 'supabase_migrations'
  ];
  v_tenant_part TEXT;
  v_clinic_part TEXT;
  v_base        TEXT;
  v_trimmed     TEXT;
  v_uuid8       TEXT;
  v_candidate   TEXT;
  v_max_base    INTEGER;
  v_attempt     INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('clinic_core.generate_tenant_schema_name'));

  v_tenant_part := btrim(regexp_replace(regexp_replace(lower(COALESCE(p_tenant_name, '')), '[^a-z0-9]+', '_', 'g'), '_+', '_', 'g'), '_');
  IF v_tenant_part LIKE '%' || v_suffix THEN
    v_tenant_part := btrim(left(v_tenant_part, length(v_tenant_part) - length(v_suffix)), '_');
  END IF;

  v_clinic_part := btrim(regexp_replace(regexp_replace(lower(COALESCE(p_clinic_name, '')), '[^a-z0-9]+', '_', 'g'), '_+', '_', 'g'), '_');
  IF v_clinic_part LIKE '%' || v_suffix THEN
    v_clinic_part := btrim(left(v_clinic_part, length(v_clinic_part) - length(v_suffix)), '_');
  END IF;

  IF v_tenant_part <> '' AND v_clinic_part <> '' AND v_tenant_part <> v_clinic_part THEN
    v_base := v_tenant_part || '_' || v_clinic_part;
  ELSE
    v_base := COALESCE(NULLIF(v_tenant_part, ''), NULLIF(v_clinic_part, ''), '');
  END IF;

  IF v_base = '' THEN
    v_base := btrim(regexp_replace(regexp_replace(lower(COALESCE(p_fallback_code, '')), '[^a-z0-9]+', '_', 'g'), '_+', '_', 'g'), '_');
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

  v_max_base := v_max_bytes - length(v_suffix) - 1 - v_uuid_len;

  LOOP
    v_attempt := v_attempt + 1;
    v_uuid8 := left(replace(gen_random_uuid()::TEXT, '-', ''), v_uuid_len);
    v_trimmed := btrim(left(v_base, v_max_base), '_');
    IF v_trimmed = '' THEN
      v_trimmed := 'clinic';
    END IF;
    v_candidate := v_trimmed || '_' || v_uuid8 || v_suffix;

    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM clinic_core."tenants" t WHERE t."schema_name" = v_candidate
    ) AND NOT EXISTS (
      SELECT 1 FROM clinic_core."tenant_registrations" tr WHERE tr."schema_name" = v_candidate
    ) AND NOT EXISTS (
      SELECT 1 FROM information_schema.schemata s WHERE s.schema_name = v_candidate
    );

    IF v_attempt >= 100 THEN
      RAISE EXCEPTION 'Unable to allocate unique tenant schema name for base %', v_base;
    END IF;
  END LOOP;

  RETURN v_candidate;
END;
$$;
