# Phase 3 — Database Migration & Rollback Runbook

## 1. Migration Sequence (`36`–`41`)

| Migration | Purpose | Destructive? | Safe to Re-run? |
|---|---|---|---|
| [36_clinic_core_schema.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/36_clinic_core_schema.sql) | Creates `clinic_core` schema, 20 enums, 3 sequences, 31 tables, `generate_tenant_schema_name()`, immutability & audit triggers, enables RLS, revokes all privileges from `PUBLIC, anon, authenticated`. | No | Yes (`IF NOT EXISTS` / `OR REPLACE`) |
| [37_seed_platform_rbac_and_settings.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/37_seed_platform_rbac_and_settings.sql) | Seeds permission categories/groups, 33 tenant + 23 `platform.*` permissions, 5 platform roles, default settings, default tax config, and tenant migration `0001`. | No | Yes (`ON CONFLICT DO UPDATE/NOTHING`) |
| [38_backfill_clinic_core_from_public.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/38_backfill_clinic_core_from_public.sql) | Zero-loss backfill of plans, features, users, tenants, registrations, memberships, subscriptions, history, payments, platform audit logs, and platform notifications from `public.*` into `clinic_core.*`. | No | Yes (`ON CONFLICT DO NOTHING`) |
| [39_auth_trigger_dual_sync.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/39_auth_trigger_dual_sync.sql) | Updates `public.handle_new_user()` to insert new signups into `clinic_core.users` and `public.profiles`, fixing the unconditional `role = 'owner'` bug and blocking privileged metadata spoofing. | No | Yes (`CREATE OR REPLACE`) |
| [40_harden_handle_new_user_email_conflict.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/40_harden_handle_new_user_email_conflict.sql) | Cleans up verified orphaned `clinic_core.users` rows and guards `auth_user_id`/`email` conflicts in `public.handle_new_user()`. | No | Yes (`CREATE OR REPLACE`) |
| [41_drop_public_subscription_tables.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/41_drop_public_subscription_tables.sql) | Runs a final idempotent backfill guard into `clinic_core`, drops the legacy `n8n-account-creation` trigger, drops `public` subscription/payment tables (`tenant_subscription_history`, `payment_records`, `tenant_subscriptions`, `subscription_features`, `subscription_plans`), orphaned enums/sequence, and legacy request/subscription columns on `public.clinics`. | Yes (drops legacy `public` subscription objects) | Yes (`IF EXISTS` / guarded `DO`) |

---

## 2. Live Tenant Cutover Procedure (`scripts/migrate-live-tenants.ts`)

1. Apply migrations `36`–`39` to PostgreSQL.
2. Run `npx tsx scripts/migrate-live-tenants.ts` (or execute via `DIRECT_URL`) to:
   - Allocate an immutable `{identifier}_clinic_schema` for each tenant in `clinic_core.tenants` using `clinic_core.generate_tenant_schema_name(slug, tenant_code)`.
   - Apply [0001_initial_tenant_schema.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/tenant-migrations/0001_initial_tenant_schema.sql) and record checksums in `{schema}.schema_migrations` and `clinic_core.tenant_applied_migrations`.
   - Disable user triggers (`trg_clinics_seed_default_rbac`, `trg_patients_assign_number`, `trg_profiles_branch_clinic`, `trg_profile_branches_clinic`) during copy (compatible with non-superuser hosted Supabase `postgres`), copy all tenant operational + RBAC rows from `public.*` preserving UUIDs, and re-enable triggers in `finally`.
   - Initialize `{schema}.tenant_configuration`.
   - Verify 100% exact row-count parity between `public.*` and `{schema}.*` before setting `provisioning_status = 'completed'`.

---

## 3. Rollback Procedure

- **During Phases 3–8 (Before Final `public.*` Archive Lock)**:
  - All original `public.*` tables and data remain completely untouched.
  - To revert `clinic_core` and restore the previous `handle_new_user()` trigger, run [36_rollback_clinic_core.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/migrations/rollback/36_rollback_clinic_core.sql) (and optionally drop any provisioned `*_clinic_schema` schemas listed after audit).

---

## 4. Post-Phase-5 Security & Legacy Cleanup Checklist (Execute ONLY After Full App Cutover)

1. ~~Remove legacy DB trigger `n8n-account-creation` on `public.tenant_subscriptions`~~ *(Completed in `41_drop_public_subscription_tables.sql`)*. Remaining legacy DB triggers containing hardcoded credentials (`n8n-apponintment-create` on `public.appointments`, `n8n-patint-created` on `public.patients`) should be removed once backend event webhook dispatch is live.
2. Revoke `anon` and `authenticated` DML privileges on archived `public.*` operational tables (`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;` — preserving `GRANT SELECT ON public.specialties TO anon, authenticated`).
3. Update `public.handle_new_user()` to write strictly to `clinic_core.users` once `public.profiles` is decommissioned.
