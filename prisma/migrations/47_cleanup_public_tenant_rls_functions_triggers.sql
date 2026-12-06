-- ============================================================================
-- Migration 47: Cleanup Public Tenant RLS, Functions & Triggers + Pin clinic_core
-- ============================================================================
-- Prerequisites:
--   Tenant migration 0002_tenant_rls_and_security_hardening.sql MUST be applied
--   and verified across all provisioned tenant schemas before running this file.
--
-- Scope:
--   1. Drop all 34 legacy tenant RLS policies in `public` (preserve `specialties_public_read`).
--   2. Drop all 7 legacy triggers on `public` tables (5 business + 2 stale webhook triggers).
--      Preserves `auth.users.on_auth_user_created` and DDL event trigger `ensure_rls`.
--   3. Drop all 9 migrated tenant business/security functions from `public`.
--   4. Revoke PUBLIC/anon/authenticated EXECUTE on `public.handle_new_user()` and
--      `public.rls_auto_enable()`.
--   5. Pin `search_path = clinic_core, pg_catalog` on all 9 `clinic_core` functions.
--   6. Leave `public` table grants unchanged.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Drop all 34 legacy tenant RLS policies in `public`
-- ----------------------------------------------------------------------------

DROP POLICY IF EXISTS "Policy with security definer functions" ON public."appointments";
DROP POLICY IF EXISTS "appointments_tenant_select" ON public."appointments";

DROP POLICY IF EXISTS "billing_catalog_items_clinic_all" ON public."billing_catalog_items";
DROP POLICY IF EXISTS "billing_catalog_items_super_admin" ON public."billing_catalog_items";

DROP POLICY IF EXISTS "Policy with security definer functions" ON public."branches";

DROP POLICY IF EXISTS "clinic_branches_owner_all" ON public."clinic_branches";
DROP POLICY IF EXISTS "clinic_branches_super_admin" ON public."clinic_branches";
DROP POLICY IF EXISTS "clinic_branches_tenant_select" ON public."clinic_branches";

DROP POLICY IF EXISTS "Policy with security definer functions" ON public."clinics";

DROP POLICY IF EXISTS "document_sequences_clinic_all" ON public."document_sequences";

DROP POLICY IF EXISTS "invoice_history_clinic_insert" ON public."invoice_history";
DROP POLICY IF EXISTS "invoice_history_clinic_select" ON public."invoice_history";
DROP POLICY IF EXISTS "invoice_history_super_admin_insert" ON public."invoice_history";
DROP POLICY IF EXISTS "invoice_history_super_admin_select" ON public."invoice_history";

DROP POLICY IF EXISTS "medications_clinic_all" ON public."medications";
DROP POLICY IF EXISTS "medications_super_admin" ON public."medications";

DROP POLICY IF EXISTS "patient_allergies_clinic_all" ON public."patient_allergies";
DROP POLICY IF EXISTS "patient_allergies_self_select" ON public."patient_allergies";

DROP POLICY IF EXISTS "patient_body_charts_clinic_all" ON public."patient_body_charts";
DROP POLICY IF EXISTS "patient_body_charts_patient_select" ON public."patient_body_charts";
DROP POLICY IF EXISTS "patient_body_charts_super_admin" ON public."patient_body_charts";

DROP POLICY IF EXISTS "patient_conditions_clinic_all" ON public."patient_conditions";
DROP POLICY IF EXISTS "patient_conditions_self_select" ON public."patient_conditions";

DROP POLICY IF EXISTS "patient_guardians_clinic_all" ON public."patient_guardians";
DROP POLICY IF EXISTS "patient_guardians_self_select" ON public."patient_guardians";

DROP POLICY IF EXISTS "patients_clinic_all" ON public."patients";
DROP POLICY IF EXISTS "patients_self_select" ON public."patients";

DROP POLICY IF EXISTS "Policy with security definer functions" ON public."profile_branches";
DROP POLICY IF EXISTS "Policy with security definer functions" ON public."profiles";
DROP POLICY IF EXISTS "Policy with security definer functions" ON public."role_group_roles";
DROP POLICY IF EXISTS "Policy with security definer functions" ON public."roles";
DROP POLICY IF EXISTS "Policy with security definer functions" ON public."tenant_roles";
DROP POLICY IF EXISTS "Policy with security definer functions" ON public."user_permissions";
DROP POLICY IF EXISTS "Policy with security definer functions" ON public."user_roles";

-- NOTE: public."specialties" policy "specialties_public_read" is intentionally preserved.

-- ----------------------------------------------------------------------------
-- 2. Drop legacy triggers on `public` tables
-- ----------------------------------------------------------------------------

DROP TRIGGER IF EXISTS "n8n-apponintment-create" ON public."appointments";
DROP TRIGGER IF EXISTS "n8n-patint-created" ON public."patients";

DROP TRIGGER IF EXISTS trg_clinics_seed_default_rbac ON public."clinics";
DROP TRIGGER IF EXISTS trg_patients_assign_number ON public."patients";
DROP TRIGGER IF EXISTS trg_profiles_branch_clinic ON public."profiles";
DROP TRIGGER IF EXISTS trg_prevent_invoice_delete ON public."invoices";
DROP TRIGGER IF EXISTS trg_prevent_invoice_history_mutation ON public."invoice_history";

-- ----------------------------------------------------------------------------
-- 3. Drop migrated tenant business & security functions from `public`
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.user_has_clinic_access(UUID);
DROP FUNCTION IF EXISTS public.claim_document_number(UUID, TEXT);
DROP FUNCTION IF EXISTS public.fn_patients_assign_number();
DROP FUNCTION IF EXISTS public.enforce_profile_branch_clinic();
DROP FUNCTION IF EXISTS public.enforce_profile_branch_row_clinic();
DROP FUNCTION IF EXISTS public.prevent_invoice_delete();
DROP FUNCTION IF EXISTS public.prevent_invoice_history_mutation();
DROP FUNCTION IF EXISTS public.seed_tenant_default_rbac(UUID);
DROP FUNCTION IF EXISTS public.trg_fn_clinics_seed_default_rbac();

-- ----------------------------------------------------------------------------
-- 4. Revoke PUBLIC/anon/authenticated EXECUTE on preserved SECURITY DEFINER functions
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. Pin search_path on all 9 `clinic_core` functions
-- ----------------------------------------------------------------------------

ALTER FUNCTION clinic_core.enforce_city_matches_country()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.enforce_immutable_tenant_schema_name()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.generate_tenant_schema_name(TEXT, TEXT, TEXT)
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.next_platform_invoice_number()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.next_tenant_code()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.prevent_billing_invoice_delete()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.prevent_platform_audit_mutation()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.set_updated_at()
  SET search_path = clinic_core, pg_catalog;

ALTER FUNCTION clinic_core.sync_tenant_schema_name_to_registration()
  SET search_path = clinic_core, pg_catalog;
