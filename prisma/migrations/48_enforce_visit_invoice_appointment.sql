-- 48_enforce_visit_invoice_appointment.sql
-- 1. Backfill any legacy unlinked visit invoices in public.invoices to their
--    matching un-invoiced appointment (same clinic_id + patient_id, preferring
--    matching catalog_item_id from invoice_items and closest timestamp).
-- 2. Change invoices.appointment_id FK to ON DELETE RESTRICT so appointments
--    referenced by invoices cannot be hard-deleted.
-- 3. Enforce that every visit invoice (COALESCE(invoice_type, 'visit') = 'visit')
--    has a non-null appointment_id via CHECK constraint.
-- 4. Re-assert appointment_id index and partial unique active-invoice index.

DO $$
DECLARE
  inv RECORD;
  matched_appt_id UUID;
BEGIN
  FOR inv IN
    SELECT i."id", i."clinic_id", i."patient_id", i."created_at"
    FROM public."invoices" i
    WHERE COALESCE(i."invoice_type", 'visit') = 'visit'
      AND i."appointment_id" IS NULL
      AND i."patient_id" IS NOT NULL
    ORDER BY i."created_at" ASC
  LOOP
    SELECT a."id"
    INTO matched_appt_id
    FROM public."appointments" a
    WHERE a."clinic_id" = inv."clinic_id"
      AND a."patient_id" = inv."patient_id"
      AND a."deleted_at" IS NULL
      AND a."status" NOT IN ('cancelled'::public."AppointmentStatus", 'no_show'::public."AppointmentStatus")
      AND NOT EXISTS (
        SELECT 1
        FROM public."invoices" existing_inv
        WHERE existing_inv."appointment_id" = a."id"
          AND existing_inv."status" <> 'cancelled'::public."InvoiceStatus"
          AND existing_inv."deleted_at" IS NULL
      )
    ORDER BY
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM public."invoice_items" ii
          WHERE ii."invoice_id" = inv."id"
            AND ii."deleted_at" IS NULL
            AND ii."catalog_item_id" IS NOT NULL
            AND ii."catalog_item_id" = a."catalog_item_id"
        ) THEN 0
        ELSE 1
      END ASC,
      CASE WHEN a."status" = 'completed'::public."AppointmentStatus" THEN 0 ELSE 1 END ASC,
      ABS(EXTRACT(EPOCH FROM (a."appointment_date" - inv."created_at"))) ASC
    LIMIT 1;

    IF matched_appt_id IS NOT NULL THEN
      UPDATE public."invoices"
      SET "appointment_id" = matched_appt_id
      WHERE "id" = inv."id";
    END IF;
  END LOOP;
END $$;

ALTER TABLE public."invoices"
  DROP CONSTRAINT IF EXISTS "invoices_appointment_id_fkey";

ALTER TABLE public."invoices"
  ADD CONSTRAINT "invoices_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES public."appointments"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_namespace n ON n."oid" = c."connamespace"
    WHERE n."nspname" = 'public'
      AND c."conname" = 'invoices_visit_requires_appointment_chk'
  ) THEN
    ALTER TABLE public."invoices"
      ADD CONSTRAINT "invoices_visit_requires_appointment_chk"
      CHECK (COALESCE("invoice_type", 'visit') <> 'visit' OR "appointment_id" IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "invoices_appointment_id_idx"
  ON public."invoices" ("appointment_id");

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_one_active_per_appointment_idx"
  ON public."invoices" ("appointment_id")
  WHERE "appointment_id" IS NOT NULL
    AND "status" <> 'cancelled'::public."InvoiceStatus"
    AND "deleted_at" IS NULL;
