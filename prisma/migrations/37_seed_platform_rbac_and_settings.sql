-- ============================================================================
-- 37_seed_platform_rbac_and_settings.sql
-- Idempotently seeds:
--   1. Unified permission categories & groups (clinic + platform)
--   2. All 33 clinic tenant permissions + 23 platform.* permissions
--   3. System platform roles & default platform role-permission grants
--   4. Default platform_settings & default tax_configurations
--   5. Version 0001 in clinic_core.tenant_migration_versions
-- ============================================================================

-- 1. Permission Categories
INSERT INTO clinic_core."permission_categories" ("id", "name", "description") VALUES
  (gen_random_uuid(), 'Clinical', 'Permissions related to patient care, diagnosis, and medical records'),
  (gen_random_uuid(), 'Billing & Finance', 'Permissions related to invoices, payments, and refunds'),
  (gen_random_uuid(), 'Inventory & Operations', 'Permissions related to pharmacy, stocks, and medical suppliers'),
  (gen_random_uuid(), 'Administration', 'Permissions related to staff profiles, roles, and settings'),
  (gen_random_uuid(), 'Platform Administration', 'SaaS platform-level administration, billing, provisioning, and governance')
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

-- 2. Permission Groups
INSERT INTO clinic_core."permission_groups" ("id", "name", "description") VALUES
  (gen_random_uuid(), 'Patients Management', 'All permissions relating to patient profiles'),
  (gen_random_uuid(), 'Appointments Booking', 'All permissions relating to schedules and appointments'),
  (gen_random_uuid(), 'Invoicing & Payments', 'All permissions relating to invoices, payments, and claims'),
  (gen_random_uuid(), 'Pharmacy & Inventory', 'All permissions relating to drugs and stocks'),
  (gen_random_uuid(), 'Staff & User Roles', 'All permissions relating to staff profiles and role assignments'),
  (gen_random_uuid(), 'Platform Tenants', 'Tenant registry, onboarding requests, approvals, and suspensions'),
  (gen_random_uuid(), 'Platform Subscriptions & Billing', 'SaaS plans, tenant subscriptions, invoices, payments, and refunds'),
  (gen_random_uuid(), 'Platform Provisioning & Ops', 'Tenant schema provisioning jobs and template migrations'),
  (gen_random_uuid(), 'Platform Security & Settings', 'Platform roles, admins, global settings, and audit logs')
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

-- 3. Authoritative Permission Catalog (33 tenant + 23 platform)
WITH all_perms ("name", "description", "scope", "category_name", "group_name") AS (
  VALUES
    -- Tenant-scoped permissions (33)
    ('patient.read',               'Can view patient details',                          'tenant', 'Clinical',               'Patients Management'),
    ('patient.create',             'Can register new patients',                         'tenant', 'Clinical',               'Patients Management'),
    ('patient.update',             'Can edit patient details',                          'tenant', 'Clinical',               'Patients Management'),
    ('patient.delete',             'Can soft-delete patients',                          'tenant', 'Clinical',               'Patients Management'),
    ('patient.export',             'Can export patient data reports',                   'tenant', 'Clinical',               'Patients Management'),
    ('patients.view',              'Can view patient list and summary',                 'tenant', 'Clinical',               'Patients Management'),
    ('patients.create',            'Can register new patients',                         'tenant', 'Clinical',               'Patients Management'),
    ('patients.update',            'Can edit patient profile details',                  'tenant', 'Clinical',               'Patients Management'),
    ('patients.archive',           'Can archive patient records',                       'tenant', 'Clinical',               'Patients Management'),
    ('patients.restore',           'Can restore archived patient records',              'tenant', 'Clinical',               'Patients Management'),
    ('patients.view_sensitive',    'Can view sensitive clinical patient fields',        'tenant', 'Clinical',               'Patients Management'),
    ('patients.view_identifiers',  'Can view national ID and sensitive identifiers',    'tenant', 'Clinical',               'Patients Management'),
    ('patients.view_all_branches', 'Can view patients across all clinic branches',      'tenant', 'Clinical',               'Patients Management'),
    ('patients.manage_contacts',   'Can manage patient contact & address details',      'tenant', 'Clinical',               'Patients Management'),
    ('patients.manage_guardians',  'Can manage patient guardians & emergency contacts', 'tenant', 'Clinical',               'Patients Management'),
    ('patients.manage_allergies',  'Can manage patient allergies',                      'tenant', 'Clinical',               'Patients Management'),
    ('patients.manage_conditions', 'Can manage patient chronic/medical conditions',     'tenant', 'Clinical',               'Patients Management'),
    ('patients.manage_insurance',  'Can manage patient insurance policies',             'tenant', 'Billing & Finance',      'Patients Management'),
    ('patients.export',            'Can export patient data',                           'tenant', 'Clinical',               'Patients Management'),
    ('patients.merge',             'Can merge duplicate patient records',               'tenant', 'Administration',         'Patients Management'),
    ('appointment.read',           'Can view appointments list',                        'tenant', 'Clinical',               'Appointments Booking'),
    ('appointment.create',         'Can schedule new appointments',                     'tenant', 'Clinical',               'Appointments Booking'),
    ('appointment.cancel',         'Can cancel scheduled appointments',                 'tenant', 'Clinical',               'Appointments Booking'),
    ('doctor.schedule.edit',       'Can edit clinical calendars',                       'tenant', 'Clinical',               'Appointments Booking'),
    ('invoice.read',               'Can view billing records',                          'tenant', 'Billing & Finance',      'Invoicing & Payments'),
    ('invoice.refund',             'Can issue billing refunds',                         'tenant', 'Billing & Finance',      'Invoicing & Payments'),
    ('inventory.stock.update',     'Can update stock counts',                           'tenant', 'Inventory & Operations', 'Pharmacy & Inventory'),
    ('inventory.stock.transfer',   'Can transfer drugs between branches',               'tenant', 'Inventory & Operations', 'Pharmacy & Inventory'),
    ('settings.roles.manage',      'Can create, edit and assign user roles',            'tenant', 'Administration',         'Staff & User Roles'),
    ('settings.audit.read',        'Can read security audit trails',                    'tenant', 'Administration',         'Staff & User Roles'),
    ('settings.users.manage',      'Can invite, edit, and manage clinic personnel',     'tenant', 'Administration',         'Staff & User Roles'),
    ('clinic.manage',              'Can manage clinic configuration and branches',      'tenant', 'Administration',         'Staff & User Roles'),
    ('branches.access_all',        'Can access records across all clinic branches',     'tenant', 'Administration',         'Staff & User Roles'),

    -- Platform-scoped permissions (23)
    ('platform.dashboard.view',     'Can view SaaS platform overview and KPIs',          'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.tenants.view',       'Can view all registered tenants and schemas',       'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.tenants.create',     'Can provision new tenants directly',                'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.tenants.approve',    'Can approve pending tenant registrations',          'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.tenants.reject',     'Can reject tenant registrations with a reason',     'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.tenants.suspend',    'Can suspend and reactivate tenants',                'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.tenants.manage',     'Can update tenant profiles, domains, and users',    'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.registrations.view',   'Can view incoming tenant registration queue',     'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.registrations.review', 'Can request additional info or review signups',   'platform', 'Platform Administration', 'Platform Tenants'),
    ('platform.subscriptions.view',   'Can view subscription plans and tenant status',   'platform', 'Platform Administration', 'Platform Subscriptions & Billing'),
    ('platform.subscriptions.manage', 'Can manage plans, upgrades, trials, and cancels', 'platform', 'Platform Administration', 'Platform Subscriptions & Billing'),
    ('platform.billing.view',         'Can view platform billing invoices and taxes',    'platform', 'Platform Administration', 'Platform Subscriptions & Billing'),
    ('platform.billing.manage',       'Can issue platform invoices, discounts, refunds', 'platform', 'Platform Administration', 'Platform Subscriptions & Billing'),
    ('platform.payments.view',        'Can view subscription payment transactions',      'platform', 'Platform Administration', 'Platform Subscriptions & Billing'),
    ('platform.payments.reconcile',   'Can record and reconcile manual/gateway payments','platform', 'Platform Administration', 'Platform Subscriptions & Billing'),
    ('platform.provisioning.view',    'Can view tenant schema provisioning jobs',        'platform', 'Platform Administration', 'Platform Provisioning & Ops'),
    ('platform.provisioning.retry',   'Can trigger or retry tenant provisioning jobs',   'platform', 'Platform Administration', 'Platform Provisioning & Ops'),
    ('platform.migrations.view',      'Can view tenant migration version matrix',        'platform', 'Platform Administration', 'Platform Provisioning & Ops'),
    ('platform.migrations.run',       'Can run and recover tenant schema migrations',    'platform', 'Platform Administration', 'Platform Provisioning & Ops'),
    ('platform.settings.view',        'Can view global platform settings',               'platform', 'Platform Administration', 'Platform Security & Settings'),
    ('platform.settings.manage',      'Can modify global platform settings',             'platform', 'Platform Administration', 'Platform Security & Settings'),
    ('platform.admins.manage',        'Can manage platform administrators and roles',    'platform', 'Platform Administration', 'Platform Security & Settings'),
    ('platform.audit.view',           'Can inspect immutable platform audit logs',       'platform', 'Platform Administration', 'Platform Security & Settings')
)
INSERT INTO clinic_core."permissions" ("id", "name", "description", "scope", "category_id", "group_id")
SELECT
  gen_random_uuid(),
  d."name",
  d."description",
  d."scope"::clinic_core."PermissionScope",
  c."id",
  g."id"
FROM all_perms d
LEFT JOIN clinic_core."permission_categories" c ON c."name" = d."category_name"
LEFT JOIN clinic_core."permission_groups" g ON g."name" = d."group_name"
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "scope"       = EXCLUDED."scope",
  "category_id" = EXCLUDED."category_id",
  "group_id"    = EXCLUDED."group_id",
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

-- 4. System Platform Roles & Permission Grants
INSERT INTO clinic_core."platform_roles" ("id", "name", "description", "is_system") VALUES
  (gen_random_uuid(), 'Platform Owner', 'Full SaaS platform ownership and administrative authority', TRUE),
  (gen_random_uuid(), 'Super Admin',    'Platform-wide super administrator', TRUE),
  (gen_random_uuid(), 'Platform Admin', 'Operations and tenant lifecycle administrator', TRUE),
  (gen_random_uuid(), 'Billing Admin',  'Subscriptions, invoicing, payments, and refunds operator', TRUE),
  (gen_random_uuid(), 'Support Agent',  'Read-only tenant support and provisioning diagnostics', TRUE)
ON CONFLICT ("name") DO UPDATE SET
  "description" = EXCLUDED."description",
  "is_system"   = TRUE,
  "is_active"   = TRUE,
  "deleted_at"  = NULL;

-- Platform Owner & Super Admin -> all platform.* permissions
INSERT INTO clinic_core."platform_role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM clinic_core."platform_roles" r
CROSS JOIN clinic_core."permissions" p
WHERE r."name" IN ('Platform Owner', 'Super Admin')
  AND p."scope" = 'platform'::clinic_core."PermissionScope"
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Platform Admin -> all platform.* except admins.manage and settings.manage
INSERT INTO clinic_core."platform_role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM clinic_core."platform_roles" r
CROSS JOIN clinic_core."permissions" p
WHERE r."name" = 'Platform Admin'
  AND p."scope" = 'platform'::clinic_core."PermissionScope"
  AND p."name" NOT IN ('platform.admins.manage', 'platform.settings.manage')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Billing Admin
INSERT INTO clinic_core."platform_role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM clinic_core."platform_roles" r
CROSS JOIN clinic_core."permissions" p
WHERE r."name" = 'Billing Admin'
  AND p."name" IN (
    'platform.dashboard.view', 'platform.tenants.view',
    'platform.subscriptions.view', 'platform.subscriptions.manage',
    'platform.billing.view', 'platform.billing.manage',
    'platform.payments.view', 'platform.payments.reconcile',
    'platform.audit.view'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Support Agent
INSERT INTO clinic_core."platform_role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM clinic_core."platform_roles" r
CROSS JOIN clinic_core."permissions" p
WHERE r."name" = 'Support Agent'
  AND p."name" IN (
    'platform.dashboard.view', 'platform.tenants.view',
    'platform.registrations.view', 'platform.subscriptions.view',
    'platform.provisioning.view', 'platform.migrations.view'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- 5. Default Platform Settings & Tax Configuration
INSERT INTO clinic_core."platform_settings" ("id", "key", "value", "value_type", "category", "description") VALUES
  (gen_random_uuid(), 'default_trial_days', '14'::jsonb, 'number', 'subscriptions', 'Default trial duration in days for new trial clinics'),
  (gen_random_uuid(), 'default_grace_period_days', '7'::jsonb, 'number', 'subscriptions', 'Default grace period in days after subscription end_date'),
  (gen_random_uuid(), 'default_currency', '"USD"'::jsonb, 'string', 'billing', 'Default SaaS billing currency'),
  (gen_random_uuid(), 'require_registration_approval', 'true'::jsonb, 'boolean', 'onboarding', 'Require platform admin approval before provisioning tenant schemas'),
  (gen_random_uuid(), 'provisioning_max_attempts', '3'::jsonb, 'number', 'provisioning', 'Maximum automatic retries for queued tenant provisioning jobs'),
  (gen_random_uuid(), 'allow_custom_subdomains', 'false'::jsonb, 'boolean', 'routing', 'Enable optional host/subdomain tenant hint resolution in proxy')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO clinic_core."tax_configurations" ("id", "name", "country", "rate_percent", "is_inclusive", "is_default", "is_active")
SELECT gen_random_uuid(), 'No Tax (Default)', NULL, 0.00, FALSE, TRUE, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM clinic_core."tax_configurations" WHERE "is_default" = TRUE
);

-- 6. Register Authoritative Tenant Template Migration Version 0001
INSERT INTO clinic_core."tenant_migration_versions" ("version", "name", "checksum", "is_active", "notes")
VALUES (
  '0001',
  'initial_tenant_schema',
  '3f7fd5ee76603f8c7d770c8e4d5e10ccb1fbf80c90d5a79c4b007549cf667cab',
  TRUE,
  'Initial clean schema-per-tenant clinic template (61 tables, 17 enums, intra-schema triggers & RBAC seed)'
)
ON CONFLICT ("version") DO UPDATE SET
  "name"      = EXCLUDED."name",
  "checksum"  = EXCLUDED."checksum",
  "is_active" = EXCLUDED."is_active";
