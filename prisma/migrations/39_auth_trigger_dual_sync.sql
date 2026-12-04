-- ============================================================================
-- 39_auth_trigger_dual_sync.sql
-- Updates public.handle_new_user() on auth.users AFTER INSERT so:
--   1. Every new auth.users signup is recorded in clinic_core.users cleanly.
--   2. Backward-compatible insert into public.profiles continues during
--      incremental cutover, fixing the unconditional role='owner' bug and
--      never allowing client metadata to self-assign app_owner/super_admin.
--   3. Never creates a tenant schema on user registration.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, clinic_core, auth
AS $$
DECLARE
  meta_tenant_id UUID := NULLIF(NEW.raw_user_meta_data->>'tenant_id', '')::UUID;
  meta_role_raw  TEXT := NULLIF(btrim(lower(COALESCE(NEW.raw_user_meta_data->>'role', ''))), '');
  safe_role      public."ProfileRole";
  resolved_email TEXT := COALESCE(NULLIF(btrim(lower(NEW.email)), ''), 'user+' || left(NEW.id::TEXT, 8) || '@placeholder.local');
BEGIN
  -- Never allow self-assignment of platform-level roles via signup metadata.
  safe_role := CASE
    WHEN meta_role_raw IN ('owner', 'staff', 'doctor', 'admin', 'patient', 'pharmacist', 'receptionist')
      THEN meta_role_raw::public."ProfileRole"
    WHEN meta_tenant_id IS NULL
      THEN 'owner'::public."ProfileRole"
    ELSE 'staff'::public."ProfileRole"
  END;

  INSERT INTO clinic_core."users" (
    "auth_user_id",
    "email",
    "full_name",
    "status"
  )
  VALUES (
    NEW.id,
    resolved_email,
    NEW.raw_user_meta_data->>'full_name',
    'active'::clinic_core."CoreUserStatus"
  )
  ON CONFLICT ("auth_user_id") DO NOTHING;

  INSERT INTO public."profiles" (
    "auth_user_id",
    "email",
    "full_name",
    "is_owner",
    "role",
    "tenant_id",
    "is_profile_completed"
  )
  VALUES (
    NEW.id,
    NEW.email,
    NEW.raw_user_meta_data->>'full_name',
    (meta_tenant_id IS NULL AND safe_role = 'owner'::public."ProfileRole"),
    safe_role,
    meta_tenant_id,
    FALSE
  )
  ON CONFLICT ("auth_user_id") DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();
