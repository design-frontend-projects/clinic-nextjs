-- ============================================================================
-- 38_backfill_clinic_core_from_public.sql
-- Idempotent, zero-loss backfill from legacy `public.*` tables into `clinic_core.*`.
-- Does NOT modify or delete any rows in `public.*`.
-- ============================================================================

-- 1. Subscription Plans & Features
INSERT INTO clinic_core."subscription_plans" (
  "id", "plan_code", "name", "description", "billing_period", "trial_days",
  "default_grace_days", "price", "currency", "max_users", "max_storage_mb",
  "max_branches", "max_doctors", "max_appointments", "max_patients", "api_limits",
  "is_public", "status", "display_order", "public_notes", "internal_notes",
  "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
)
SELECT
  sp."id",
  COALESCE(NULLIF(btrim(regexp_replace(lower(sp."name"), '[^a-z0-9]+', '_', 'g'), '_'), ''), 'plan')
    || '_' || left(sp."id"::TEXT, 8),
  sp."name",
  sp."description",
  sp."billing_period"::TEXT::clinic_core."BillingPeriod",
  sp."trial_days",
  7,
  sp."price",
  sp."currency",
  sp."max_users",
  sp."max_storage_mb",
  sp."max_branches",
  sp."max_doctors",
  sp."max_appointments",
  sp."max_patients",
  sp."api_limits",
  TRUE,
  sp."status"::TEXT::clinic_core."PlanStatus",
  sp."display_order",
  sp."public_notes",
  sp."internal_notes",
  sp."created_at",
  sp."updated_at",
  sp."deleted_at",
  sp."created_by",
  sp."updated_by"
FROM public."subscription_plans" sp
ON CONFLICT ("id") DO NOTHING;

INSERT INTO clinic_core."subscription_features" (
  "id", "plan_id", "feature_name", "is_enabled", "configuration"
)
SELECT
  sf."id",
  sf."plan_id",
  sf."feature_name",
  sf."is_enabled",
  sf."configuration"
FROM public."subscription_features" sf
JOIN clinic_core."subscription_plans" sp ON sp."id" = sf."plan_id"
ON CONFLICT ("id") DO NOTHING;

-- 2. Central Users (prioritizing live auth.users accounts and disambiguating duplicate emails)
WITH ranked_profiles AS (
  SELECT
    p."id",
    p."auth_user_id",
    COALESCE(NULLIF(btrim(lower(p."email")), ''), 'user+' || left(p."auth_user_id"::TEXT, 8) || '@placeholder.local') AS norm_email,
    p."full_name",
    p."phone",
    p."role"::TEXT AS role_txt,
    p."status"::TEXT AS status_txt,
    p."created_at",
    EXISTS (SELECT 1 FROM auth.users au WHERE au.id = p."auth_user_id") AS has_auth_user
  FROM public."profiles" p
),
deduped_profiles AS (
  SELECT
    rp.*,
    ROW_NUMBER() OVER (
      PARTITION BY rp.norm_email
      ORDER BY rp.has_auth_user DESC, rp."created_at" ASC, rp."id" ASC
    ) AS email_rank
  FROM ranked_profiles rp
)
INSERT INTO clinic_core."users" (
  "id", "auth_user_id", "email", "full_name", "phone",
  "is_platform_admin", "platform_role", "status", "created_at"
)
SELECT
  dp."id",
  dp."auth_user_id",
  CASE
    WHEN dp.email_rank = 1
      AND NOT EXISTS (SELECT 1 FROM clinic_core."users" u WHERE lower(u."email") = dp.norm_email AND u."auth_user_id" <> dp."auth_user_id")
    THEN dp.norm_email
    ELSE 'legacy+' || left(dp."auth_user_id"::TEXT, 8) || '+' || dp.norm_email
  END,
  dp."full_name",
  dp."phone",
  dp.role_txt IN ('app_owner', 'super_admin'),
  CASE dp.role_txt
    WHEN 'app_owner' THEN 'platform_owner'::clinic_core."PlatformAdminRole"
    WHEN 'super_admin' THEN 'super_admin'::clinic_core."PlatformAdminRole"
    ELSE NULL
  END,
  dp.status_txt::clinic_core."CoreUserStatus",
  dp."created_at"
FROM deduped_profiles dp
ON CONFLICT ("auth_user_id") DO NOTHING;

-- Synthesize clinic_core.users rows for any clinic owners lacking a public.profiles row
INSERT INTO clinic_core."users" (
  "auth_user_id", "email", "full_name", "phone", "is_platform_admin", "status", "created_at"
)
SELECT DISTINCT ON (c."auth_user_id")
  c."auth_user_id",
  CASE
    WHEN candidate.raw_email IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM clinic_core."users" u WHERE lower(u."email") = lower(candidate.raw_email))
    THEN lower(candidate.raw_email)
    ELSE 'owner+' || left(c."auth_user_id"::TEXT, 8) || '@placeholder.local'
  END,
  COALESCE(candidate.raw_name, c."name"),
  c."phone",
  FALSE,
  CASE WHEN c."status"::TEXT = 'suspended' THEN 'inactive'::clinic_core."CoreUserStatus" ELSE 'active'::clinic_core."CoreUserStatus" END,
  c."created_at"
FROM public."clinics" c
LEFT JOIN auth.users au ON au.id = c."auth_user_id"
CROSS JOIN LATERAL (
  SELECT
    COALESCE(NULLIF(btrim(au.email), ''), NULLIF(btrim(c."email"), '')) AS raw_email,
    NULLIF(btrim(au.raw_user_meta_data->>'full_name'), '') AS raw_name
) candidate
WHERE c."auth_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM clinic_core."users" u WHERE u."auth_user_id" = c."auth_user_id")
ORDER BY c."auth_user_id", c."is_primary" DESC NULLS LAST, c."created_at" ASC
ON CONFLICT ("auth_user_id") DO NOTHING;

-- Assign Platform Roles to platform admins
INSERT INTO clinic_core."platform_user_roles" ("id", "user_id", "role_id")
SELECT
  gen_random_uuid(),
  u."id",
  pr."id"
FROM clinic_core."users" u
JOIN clinic_core."platform_roles" pr
  ON pr."name" = CASE u."platform_role"::TEXT
    WHEN 'platform_owner' THEN 'Platform Owner'
    WHEN 'super_admin' THEN 'Super Admin'
    WHEN 'platform_admin' THEN 'Platform Admin'
    WHEN 'billing_admin' THEN 'Billing Admin'
    WHEN 'support' THEN 'Support Agent'
    ELSE NULL
  END
WHERE u."is_platform_admin" = TRUE
ON CONFLICT ("user_id", "role_id") DO NOTHING;

-- 3. Tenants Registry (one tenant organization per owner account; schema_name assigned during provisioning)
WITH primary_clinics AS (
  SELECT DISTINCT ON (COALESCE(c."auth_user_id", c."id"))
    c.*,
    u."id" AS core_owner_user_id
  FROM public."clinics" c
  JOIN clinic_core."users" u ON u."auth_user_id" = c."auth_user_id"
  ORDER BY COALESCE(c."auth_user_id", c."id"), c."is_primary" DESC NULLS LAST, c."created_at" ASC
)
INSERT INTO clinic_core."tenants" (
  "id", "tenant_code", "slug", "tenant_name", "owner_user_id", "schema_name",
  "status", "approval_status", "provisioning_status", "subscription_status",
  "contact_email", "contact_phone", "created_at", "activated_at", "suspended_at"
)
SELECT
  pc."id",
  clinic_core.next_tenant_code(),
  left(
    COALESCE(
      NULLIF(btrim(regexp_replace(lower(pc."name"), '[^a-z0-9]+', '_', 'g'), '_'), ''),
      'clinic'
    ),
    55
  ) || '_' || left(pc."id"::TEXT, 8),
  pc."name",
  pc.core_owner_user_id,
  NULL,
  CASE pc."status"::TEXT
    WHEN 'active' THEN 'active'::clinic_core."TenantStatus"
    WHEN 'suspended' THEN 'suspended'::clinic_core."TenantStatus"
    WHEN 'trial' THEN 'active'::clinic_core."TenantStatus"
    WHEN 'under_review' THEN 'pending_approval'::clinic_core."TenantStatus"
    WHEN 'rejected' THEN 'rejected'::clinic_core."TenantStatus"
    ELSE 'active'::clinic_core."TenantStatus"
  END,
  CASE pc."status"::TEXT
    WHEN 'under_review' THEN 'pending'::clinic_core."TenantApprovalStatus"
    WHEN 'rejected' THEN 'rejected'::clinic_core."TenantApprovalStatus"
    ELSE 'approved'::clinic_core."TenantApprovalStatus"
  END,
  'not_started'::clinic_core."TenantProvisioningStatus",
  CASE pc."status"::TEXT
    WHEN 'suspended' THEN 'suspended'::clinic_core."SubscriptionStatus"
    WHEN 'under_review' THEN 'pending_approval'::clinic_core."SubscriptionStatus"
    WHEN 'rejected' THEN 'cancelled'::clinic_core."SubscriptionStatus"
    WHEN 'trial' THEN 'trial'::clinic_core."SubscriptionStatus"
    ELSE 'active'::clinic_core."SubscriptionStatus"
  END,
  pc."email",
  pc."phone",
  pc."created_at",
  pc."activated_at",
  CASE WHEN pc."status"::TEXT = 'suspended' THEN pc."updated_at" ELSE NULL END
FROM primary_clinics pc
WHERE NOT EXISTS (SELECT 1 FROM clinic_core."tenants" t WHERE t."id" = pc."id")
ON CONFLICT ("id") DO NOTHING;

INSERT INTO clinic_core."tenant_onboarding_history" ("id", "tenant_id", "event_type", "to_status", "notes")
SELECT
  gen_random_uuid(),
  t."id",
  'LEGACY_BACKFILL',
  t."status"::TEXT,
  'Initial tenant registry backfill from public.clinics'
FROM clinic_core."tenants" t
WHERE NOT EXISTS (
  SELECT 1 FROM clinic_core."tenant_onboarding_history" h
  WHERE h."tenant_id" = t."id" AND h."event_type" = 'LEGACY_BACKFILL'
);

-- 4. Tenant Registrations (preserve request_ref for backfilled tenants)
INSERT INTO clinic_core."tenant_registrations" (
  "id", "tenant_id", "request_ref", "requested_plan_id", "specialty_id",
  "applicant_name", "applicant_email", "applicant_phone", "clinic_name",
  "registration_number", "reviewed_by", "reviewed_at", "rejection_reason", "created_at"
)
SELECT
  gen_random_uuid(),
  t."id",
  COALESCE(c."request_ref", 'REQ-LEGACY-' || left(t."id"::TEXT, 8)),
  COALESCE(
    (SELECT ts."plan_id" FROM public."tenant_subscriptions" ts WHERE ts."tenant_id" = u."auth_user_id" LIMIT 1),
    (SELECT sp."id" FROM clinic_core."subscription_plans" sp WHERE sp."deleted_at" IS NULL ORDER BY sp."display_order" ASC, sp."created_at" ASC LIMIT 1)
  ),
  c."specialty_id",
  COALESCE(u."full_name", t."tenant_name"),
  u."email",
  COALESCE(u."phone", c."phone"),
  c."name",
  c."registration_number",
  CASE WHEN c."reviewed_by" IS NOT NULL AND EXISTS (SELECT 1 FROM clinic_core."users" ru WHERE ru."id" = c."reviewed_by") THEN c."reviewed_by" ELSE NULL END,
  c."reviewed_at",
  c."rejection_reason",
  c."created_at"
FROM clinic_core."tenants" t
JOIN clinic_core."users" u ON u."id" = t."owner_user_id"
JOIN public."clinics" c ON c."id" = t."id"
WHERE EXISTS (SELECT 1 FROM clinic_core."subscription_plans" LIMIT 1)
ON CONFLICT ("tenant_id") DO NOTHING;

-- 5. Tenant Memberships (all non-platform users belonging to a tenant clinic)
INSERT INTO clinic_core."tenant_memberships" (
  "id", "user_id", "tenant_id", "tenant_profile_id", "role", "is_primary_owner", "status", "created_at"
)
SELECT
  gen_random_uuid(),
  u."id",
  t."id",
  p."id",
  CASE COALESCE(p."role"::TEXT, 'staff')
    WHEN 'owner' THEN 'owner'::clinic_core."TenantMembershipRole"
    WHEN 'admin' THEN 'admin'::clinic_core."TenantMembershipRole"
    WHEN 'super_admin' THEN 'admin'::clinic_core."TenantMembershipRole"
    WHEN 'doctor' THEN 'doctor'::clinic_core."TenantMembershipRole"
    WHEN 'receptionist' THEN 'receptionist'::clinic_core."TenantMembershipRole"
    WHEN 'pharmacist' THEN 'pharmacist'::clinic_core."TenantMembershipRole"
    WHEN 'patient' THEN 'patient'::clinic_core."TenantMembershipRole"
    ELSE 'staff'::clinic_core."TenantMembershipRole"
  END,
  (p."role"::TEXT = 'owner' OR p."is_owner" = TRUE),
  p."status"::TEXT::clinic_core."TenantMembershipStatus",
  p."created_at"
FROM public."profiles" p
JOIN clinic_core."users" u ON u."auth_user_id" = p."auth_user_id"
JOIN public."clinics" c ON c."id" = COALESCE(p."tenant_id", p."clinic_id")
JOIN clinic_core."users" owner_u ON owner_u."auth_user_id" = c."auth_user_id"
JOIN clinic_core."tenants" t ON t."owner_user_id" = owner_u."id"
WHERE COALESCE(p."role"::TEXT, '') NOT IN ('app_owner')
ON CONFLICT ("user_id", "tenant_id") DO NOTHING;

-- Ensure every tenant owner has an owner membership row even if public.profiles had no row
INSERT INTO clinic_core."tenant_memberships" (
  "id", "user_id", "tenant_id", "role", "is_primary_owner", "status"
)
SELECT
  gen_random_uuid(),
  t."owner_user_id",
  t."id",
  'owner'::clinic_core."TenantMembershipRole",
  TRUE,
  CASE WHEN t."status" = 'suspended'::clinic_core."TenantStatus"
    THEN 'inactive'::clinic_core."TenantMembershipStatus"
    ELSE 'active'::clinic_core."TenantMembershipStatus"
  END
FROM clinic_core."tenants" t
ON CONFLICT ("user_id", "tenant_id") DO NOTHING;

-- 6. Tenant Subscriptions, History & Platform Payments
INSERT INTO clinic_core."tenant_subscriptions" (
  "id", "tenant_id", "plan_id", "status", "billing_cycle", "start_date", "end_date",
  "renewal_date", "activated_at", "grace_period_days", "price", "discount_amount",
  "currency", "payment_status", "payment_reference", "notes",
  "created_at", "updated_at", "created_by", "updated_by"
)
SELECT
  ts."id",
  t."id",
  ts."plan_id",
  ts."status"::TEXT::clinic_core."SubscriptionStatus",
  ts."billing_cycle"::TEXT::clinic_core."BillingPeriod",
  ts."start_date",
  ts."end_date",
  ts."renewal_date",
  ts."activated_at",
  ts."grace_period_days",
  ts."price",
  ts."discount",
  ts."currency",
  CASE ts."payment_status"::TEXT
    WHEN 'paid' THEN 'succeeded'::clinic_core."PlatformPaymentStatus"
    WHEN 'refunded' THEN 'refunded'::clinic_core."PlatformPaymentStatus"
    ELSE 'pending'::clinic_core."PlatformPaymentStatus"
  END,
  ts."payment_reference",
  ts."notes",
  ts."created_at",
  ts."updated_at",
  ts."created_by",
  ts."updated_by"
FROM public."tenant_subscriptions" ts
JOIN clinic_core."users" u ON u."auth_user_id" = ts."tenant_id"
JOIN clinic_core."tenants" t ON t."owner_user_id" = u."id"
ON CONFLICT ("id") DO NOTHING;

UPDATE clinic_core."tenants" t
SET "subscription_status" = ts."status"
FROM clinic_core."tenant_subscriptions" ts
WHERE ts."tenant_id" = t."id";

INSERT INTO clinic_core."tenant_subscription_history" (
  "id", "tenant_subscription_id", "action", "previous_data", "new_data", "changed_by", "changed_at"
)
SELECT
  h."id",
  h."tenant_subscription_id",
  h."action",
  h."previous_data",
  h."new_data",
  h."changed_by",
  h."changed_at"
FROM public."tenant_subscription_history" h
JOIN clinic_core."tenant_subscriptions" ts ON ts."id" = h."tenant_subscription_id"
ON CONFLICT ("id") DO NOTHING;

INSERT INTO clinic_core."billing_payments" (
  "id", "tenant_id", "subscription_id", "amount", "currency", "status",
  "transaction_ref", "paid_at", "notes", "created_at"
)
SELECT
  pr."id",
  ts."tenant_id",
  ts."id",
  pr."amount",
  pr."currency",
  CASE pr."status"::TEXT
    WHEN 'paid' THEN 'succeeded'::clinic_core."PlatformPaymentStatus"
    WHEN 'refunded' THEN 'refunded'::clinic_core."PlatformPaymentStatus"
    ELSE 'pending'::clinic_core."PlatformPaymentStatus"
  END,
  pr."reference",
  pr."payment_date",
  pr."notes",
  pr."payment_date"
FROM public."payment_records" pr
JOIN clinic_core."tenant_subscriptions" ts ON ts."id" = pr."tenant_subscription_id"
ON CONFLICT ("id") DO NOTHING;

-- 7. Platform Audit Logs & Platform Notifications
INSERT INTO clinic_core."platform_audit_logs" (
  "id", "tenant_id", "actor_user_id", "actor_email", "action",
  "entity_type", "entity_id", "old_values", "new_values", "ip_address", "user_agent", "created_at"
)
SELECT
  al."id",
  t."id",
  CASE WHEN al."actor_id" IS NOT NULL AND EXISTS (SELECT 1 FROM clinic_core."users" u WHERE u."id" = al."actor_id") THEN al."actor_id" ELSE NULL END,
  al."actor_email",
  al."action",
  al."entity_type",
  al."entity_id",
  al."old_values",
  al."new_values",
  al."ip_address",
  al."user_agent",
  al."created_at"
FROM public."audit_logs" al
LEFT JOIN public."clinics" c ON c."id" = al."tenant_id"
LEFT JOIN clinic_core."users" owner_u ON owner_u."auth_user_id" = c."auth_user_id"
LEFT JOIN clinic_core."tenants" t ON t."owner_user_id" = owner_u."id"
WHERE al."action" IN (
  'TENANT_CREATED', 'TENANT_SUSPENDED', 'TENANT_ACTIVATED',
  'TENANT_REQUEST_SUBMITTED', 'TENANT_REQUEST_APPROVED', 'TENANT_REQUEST_REJECTED',
  'USER_BLOCKED', 'USER_UNBLOCKED'
)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO clinic_core."platform_notifications" (
  "id", "tenant_id", "group_id", "sender_user_id", "recipient_user_id",
  "title", "body", "category", "priority", "deep_link", "status", "read_at", "created_at", "updated_at"
)
SELECT
  n."id",
  t."id",
  n."group_id",
  CASE WHEN EXISTS (SELECT 1 FROM clinic_core."users" su WHERE su."id" = n."sender_id") THEN n."sender_id" ELSE NULL END,
  ru."id",
  n."title",
  n."body",
  n."category",
  n."priority",
  n."deep_link",
  n."status",
  n."read_at",
  n."created_at",
  n."updated_at"
FROM public."notifications" n
JOIN clinic_core."users" ru ON ru."id" = n."recipient_id"
LEFT JOIN public."clinics" c ON c."id" = n."tenant_id"
LEFT JOIN clinic_core."users" owner_u ON owner_u."auth_user_id" = c."auth_user_id"
LEFT JOIN clinic_core."tenants" t ON t."owner_user_id" = owner_u."id"
WHERE n."sender_role" IN ('app_owner', 'super_admin')
   OR n."recipient_role" IN ('app_owner', 'super_admin')
ON CONFLICT ("id") DO NOTHING;
