-- 35_appointment_invoices_and_realtime_rls.sql
-- 1. Backfill profiles.clinic_id from tenant_id for legacy/invited rows so
--    RLS and tenant filters behave consistently.
-- 2. Update appointments_tenant_select RLS policy so Supabase Realtime delivers
--    staff inserts/updates to doctors whose clinic_id was null or who work
--    across multiple clinics via profile_branches.
-- 3. Link invoices to appointments via appointment_id and enforce at most one
--    active (non-cancelled, non-deleted) invoice per appointment.
--
-- Apply manually in the Supabase SQL editor (idempotent — safe to re-run).

-- 1. Backfill profiles.clinic_id from tenant_id
UPDATE public.profiles p
SET clinic_id = p.tenant_id
WHERE p.clinic_id IS NULL
  AND p.tenant_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM public.clinics c WHERE c.id = p.tenant_id
  );

-- 2. Fix appointments_tenant_select RLS + ensure publication & replica identity
ALTER TABLE public.appointments REPLICA IDENTITY FULL;

DROP POLICY IF EXISTS "appointments_tenant_select" ON public.appointments;
CREATE POLICY "appointments_tenant_select" ON public.appointments
  FOR SELECT TO authenticated
  USING (
    "clinic_id" IN (
      SELECT p."clinic_id" FROM public.profiles p
      WHERE p."auth_user_id" = auth.uid() AND p."clinic_id" IS NOT NULL
      UNION
      SELECT p."tenant_id" FROM public.profiles p
      WHERE p."auth_user_id" = auth.uid() AND p."tenant_id" IS NOT NULL
      UNION
      SELECT pb."clinic_id" FROM public.profile_branches pb
      JOIN public.profiles p ON p."id" = pb."profile_id"
      WHERE p."auth_user_id" = auth.uid()
    )
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'appointments'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.appointments;
    END IF;
  END IF;
END $$;

-- 3. Add appointment_id to invoices + partial unique index preventing duplicate active invoices
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS "appointment_id" uuid
  REFERENCES public.appointments("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "invoices_appointment_id_idx"
  ON public.invoices ("appointment_id");

CREATE UNIQUE INDEX IF NOT EXISTS "invoices_one_active_per_appointment_idx"
  ON public.invoices ("appointment_id")
  WHERE "appointment_id" IS NOT NULL
    AND "status" <> 'cancelled'
    AND "deleted_at" IS NULL;
