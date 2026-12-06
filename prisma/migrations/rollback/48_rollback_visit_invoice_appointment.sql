-- 48_rollback_visit_invoice_appointment.sql
ALTER TABLE public."invoices"
  DROP CONSTRAINT IF EXISTS "invoices_visit_requires_appointment_chk";

ALTER TABLE public."invoices"
  DROP CONSTRAINT IF EXISTS "invoices_appointment_id_fkey";

ALTER TABLE public."invoices"
  ADD CONSTRAINT "invoices_appointment_id_fkey"
  FOREIGN KEY ("appointment_id") REFERENCES public."appointments"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
