-- ============================================================================
-- Tenant Migration 0003: Enforce Visit Invoice <-> Appointment Relationship
-- ============================================================================
-- Rendered per tenant schema by src/lib/provisioning/migration-manifest.ts
-- Placeholders:
--   {{SCHEMA_IDENT}}   -> double-quoted validated identifier ("<name>_clinic_schema")
--   {{SCHEMA_LITERAL}} -> single-quoted validated literal ('<name>_clinic_schema')
-- ============================================================================

-- 1. Backfill any legacy unlinked visit invoices to their matching appointment
DO $$
DECLARE
  inv RECORD;
  matched_appt_id UUID;
BEGIN
  FOR inv IN
    SELECT i."id", i."clinic_id", i."patient_id", i."created_at"
    FROM {{SCHEMA_IDENT}}."invoices" i
    WHERE COALESCE(i."invoice_type", 'visit') = 'visit'
      AND i."appointment_id" IS NULL
      AND i."patient_id" IS NOT NULL
    ORDER BY i."created_at" ASC
  LOOP
    SELECT a."id"
    INTO matched_appt_id
    FROM {{SCHEMA_IDENT}}."appointments" a
    WHERE a."clinic_id" = inv."clinic_id"
      AND a."patient_id" = inv."patient_id"
      AND a."deleted_at" IS NULL
      AND a."status" NOT IN (
        'cancelled'::{{SCHEMA_IDENT}}."AppointmentStatus",
        'no_show'::{{SCHEMA_IDENT}}."AppointmentStatus"
      )
      AND NOT EXISTS (
        SELECT 1
        FROM {{SCHEMA_IDENT}}."invoices" existing_inv
        WHERE existing_inv."appointment_id" = a."id"
          AND existing_inv."status" <> 'cancelled'::{{SCHEMA_IDENT}}."InvoiceStatus"
          AND existing_inv."deleted_at" IS NULL
      )
    ORDER BY
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM {{SCHEMA_IDENT}}."invoice_items" ii
          WHERE ii."invoice_id" = inv."id"
            AND ii."deleted_at" IS NULL
            AND ii."catalog_item_id" IS NOT NULL
            AND ii."catalog_item_id" = a."catalog_item_id"
        ) THEN 0
        ELSE 1
      END ASC,
      CASE WHEN a."status" = 'completed'::{{SCHEMA_IDENT}}."AppointmentStatus" THEN 0 ELSE 1 END ASC,
      ABS(EXTRACT(EPOCH FROM (a."appointment_date" - inv."created_at"))) ASC
    LIMIT 1;

    IF matched_appt_id IS NOT NULL THEN
      UPDATE {{SCHEMA_IDENT}}."invoices"
      SET "appointment_id" = matched_appt_id
      WHERE "id" = inv."id";
    END IF;
  END LOOP;
END $$;

-- 2. Harden appointment_id FK to ON DELETE RESTRICT
ALTER TABLE {{SCHEMA_IDENT}}."invoices"
  DROP CONSTRAINT IF EXISTS "invoices_appointment_id_fkey";

ALTER TABLE {{SCHEMA_IDENT}}."invoices"
  ADD CONSTRAINT "invoices_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES {{SCHEMA_IDENT}}."appointments"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3. Enforce non-null appointment_id for visit invoices
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_namespace n ON n."oid" = c."connamespace"
    WHERE n."nspname" = {{SCHEMA_LITERAL}}
      AND c."conname" = 'invoices_visit_requires_appointment_chk'
  ) THEN
    ALTER TABLE {{SCHEMA_IDENT}}."invoices"
      ADD CONSTRAINT "invoices_visit_requires_appointment_chk"
      CHECK (COALESCE("invoice_type", 'visit') <> 'visit' OR "appointment_id" IS NOT NULL);
  END IF;
END $$;

-- 4. Re-assert appointment_id indexes
CREATE INDEX IF NOT EXISTS "invoices_appointment_id_idx"
  ON {{SCHEMA_IDENT}}."invoices" ("appointment_id");

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_one_active_per_appointment_idx"
  ON {{SCHEMA_IDENT}}."invoices" ("appointment_id")
  WHERE "appointment_id" IS NOT NULL
    AND "status" <> 'cancelled'::{{SCHEMA_IDENT}}."InvoiceStatus"
    AND "deleted_at" IS NULL;
