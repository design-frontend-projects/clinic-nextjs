-- ============================================================================
-- ROLLBACK SCRIPT: 36_rollback_clinic_core.sql
-- Reverts Phase 3 clinic_core schema & dual-sync trigger cleanly while
-- leaving all original public.* tables and data 100% intact.
--
-- WARNING: Only execute BEFORE switching production application traffic
--          exclusively to clinic_core / tenant schemas.
-- ============================================================================

-- 1. Restore original handle_new_user() without clinic_core reference
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  meta_tenant_id UUID := NULLIF(NEW.raw_user_meta_data->>'tenant_id', '')::UUID;
BEGIN
  INSERT INTO public.profiles (
    auth_user_id,
    email,
    full_name,
    is_owner,
    role,
    tenant_id,
    is_profile_completed
  )
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'full_name',
    meta_tenant_id IS NULL,
    'owner',
    meta_tenant_id,
    FALSE
  )
  ON CONFLICT (auth_user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- 2. Drop provisioned tenant schemas if rolling back completely
--    (uncomment and list schemas explicitly after audit)
-- DROP SCHEMA IF EXISTS "<tenant>_clinic_schema" CASCADE;

-- 3. Drop clinic_core platform schema
DROP SCHEMA IF EXISTS clinic_core CASCADE;
