-- ============================================================================
-- 42_fix_handle_new_user_tenant_fk.sql
-- Fixes public.handle_new_user() failing with SQLSTATE 23503
-- (profiles_tenant_id_fkey) when auth.admin.createUser() creates a user for
-- an isolated schema-per-tenant clinic whose UUID does not exist in
-- public.clinics. Also guards UUID parsing of raw_user_meta_data->>'tenant_id'.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, clinic_core, auth
AS $$
DECLARE
  meta_tenant_id_raw TEXT := NULLIF(btrim(COALESCE(NEW.raw_user_meta_data->>'tenant_id', '')), '');
  meta_tenant_id     UUID := NULL;
  public_tenant_id   UUID := NULL;
  meta_role_raw      TEXT := NULLIF(btrim(lower(COALESCE(NEW.raw_user_meta_data->>'role', ''))), '');
  safe_role          public."ProfileRole";
  resolved_email     TEXT := COALESCE(NULLIF(btrim(lower(NEW.email)), ''), 'user+' || left(NEW.id::TEXT, 8) || '@placeholder.local');
BEGIN
  IF meta_tenant_id_raw IS NOT NULL THEN
    BEGIN
      meta_tenant_id := meta_tenant_id_raw::UUID;
    EXCEPTION WHEN invalid_text_representation THEN
      meta_tenant_id := NULL;
    END;
  END IF;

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

  -- Only populate public.profiles.tenant_id when the clinic exists in
  -- public.clinics (legacy shared-schema tenants). Schema-per-tenant clinics
  -- exist only in `{tenant}_clinic_schema.clinics`, so referencing them here
  -- violates profiles_tenant_id_fkey (SQLSTATE 23503).
  IF meta_tenant_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public."clinics" c WHERE c."id" = meta_tenant_id) THEN
    public_tenant_id := meta_tenant_id;
  END IF;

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
    public_tenant_id,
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
