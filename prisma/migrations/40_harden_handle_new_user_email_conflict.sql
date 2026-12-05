-- ============================================================================
-- 40_harden_handle_new_user_email_conflict.sql
-- Hardens public.handle_new_user() so verified orphan rows in clinic_core.users
-- (no auth.users row, non-admin, 0 owned tenants, 0 memberships) are cleaned
-- up before inserting, and guards both auth_user_id and email unique
-- constraints with ON CONFLICT DO NOTHING so GoTrue createUser() never aborts
-- with SQLSTATE 23505.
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

  -- Clean up any verified orphan clinic_core.users row sharing this email
  DELETE FROM clinic_core."users" u
  WHERE lower(u."email") = lower(resolved_email)
    AND u."auth_user_id" <> NEW.id
    AND u."is_platform_admin" = FALSE
    AND NOT EXISTS (SELECT 1 FROM auth.users au WHERE au.id = u."auth_user_id")
    AND NOT EXISTS (SELECT 1 FROM clinic_core."tenants" t WHERE t."owner_user_id" = u."id")
    AND NOT EXISTS (SELECT 1 FROM clinic_core."tenant_memberships" tm WHERE tm."user_id" = u."id");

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
  ON CONFLICT DO NOTHING;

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
