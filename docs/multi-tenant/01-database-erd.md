# Phase 2 — Multi-Tenant Database Design & ERD

This document defines the final **Schema-per-Tenant** database design for ClinicPro, separating centralized SaaS platform operations (`clinic_core`) from isolated tenant clinic operations (`{unique_tenant_identifier}_clinic_schema`) while keeping Supabase internal schemas (`auth`, `storage`, `realtime`, `vault`) untouched and `public.specialties` as a global read-only catalog.

---

## 1. Central Platform Schema (`clinic_core`) ERD

Prisma source of truth: [core.prisma](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/core.prisma) -> generated client in `src/generated/prisma-core`.

```mermaid
erDiagram
    USERS ||--o{ TENANTS : "owns"
    USERS ||--o{ TENANT_MEMBERSHIPS : "member_of"
    USERS ||--o{ PLATFORM_USER_ROLES : "assigned"
    PLATFORM_ROLES ||--o{ PLATFORM_USER_ROLES : "granted_to"
    PLATFORM_ROLES ||--o{ PLATFORM_ROLE_PERMISSIONS : "includes"
    PERMISSIONS ||--o{ PLATFORM_ROLE_PERMISSIONS : "defines"
    PERMISSION_CATEGORIES ||--o{ PERMISSIONS : "groups"
    PERMISSION_GROUPS ||--o{ PERMISSIONS : "clusters"
    USERS ||--o{ PLATFORM_AUDIT_LOGS : "performs"
    TENANTS ||--o{ PLATFORM_AUDIT_LOGS : "scoped_to"
    TENANTS ||--o{ PLATFORM_NOTIFICATIONS : "relates_to"

    TENANTS ||--o| TENANT_REGISTRATIONS : "originated_from"
    TENANTS ||--o{ TENANT_MEMBERSHIPS : "grants_access"
    TENANTS ||--o{ TENANT_ONBOARDING_HISTORY : "logs"
    TENANTS ||--o| TENANT_SUBSCRIPTIONS : "subscribes"
    TENANTS ||--o{ TENANT_ENTITLEMENT_OVERRIDES : "overrides"

    SUBSCRIPTION_PLANS ||--o{ SUBSCRIPTION_FEATURES : "enables"
    SUBSCRIPTION_PLANS ||--o{ TENANT_SUBSCRIPTIONS : "governs"
    SUBSCRIPTION_PLANS ||--o{ TENANT_REGISTRATIONS : "requested_on"
    TENANT_SUBSCRIPTIONS ||--o{ TENANT_SUBSCRIPTION_HISTORY : "audits"
    BILLING_DISCOUNTS ||--o{ TENANT_SUBSCRIPTIONS : "discounts"

    TENANTS ||--o{ BILLING_INVOICES : "billed_by"
    TENANT_SUBSCRIPTIONS ||--o{ BILLING_INVOICES : "generates"
    BILLING_INVOICES ||--o{ BILLING_INVOICE_ITEMS : "contains"
    BILLING_INVOICES ||--o{ BILLING_PAYMENTS : "settled_by"
    BILLING_PAYMENT_METHODS ||--o{ BILLING_PAYMENTS : "used_for"
    BILLING_PAYMENTS ||--o{ BILLING_REFUNDS : "refunded_by"
    BILLING_INVOICES ||--o{ FAILED_PAYMENT_ATTEMPTS : "records_failures"

    TENANTS ||--o{ PROVISIONING_JOBS : "provisioned_by"
    PROVISIONING_JOBS ||--o{ PROVISIONING_JOB_STEPS : "tracks_steps"
    TENANTS ||--o{ TENANT_APPLIED_MIGRATIONS : "migrated_to"
    TENANT_MIGRATION_VERSIONS ||--o{ TENANT_APPLIED_MIGRATIONS : "defines_version"

    CURRENCIES ||--o{ COUNTRIES : "default_currency_for"
    COUNTRIES ||--o{ CITIES : "contains"
    CURRENCIES ||--o{ TENANTS : "default_currency"
    COUNTRIES ||--o{ TENANTS : "located_in"
    CITIES ||--o{ TENANTS : "based_in"
    COUNTRIES ||--o{ TENANT_REGISTRATIONS : "applicant_country"
    CITIES ||--o{ TENANT_REGISTRATIONS : "applicant_city"
    COUNTRIES ||--o{ TAX_CONFIGURATIONS : "tax_jurisdiction"
    CURRENCIES ||--o{ SUBSCRIPTION_PLANS : "priced_in_code"
    CURRENCIES ||--o{ TENANT_SUBSCRIPTIONS : "billed_in_code"
    CURRENCIES ||--o{ BILLING_INVOICES : "invoiced_in_code"
    CURRENCIES ||--o{ BILLING_PAYMENTS : "paid_in_code"
    CURRENCIES ||--o{ BILLING_REFUNDS : "refunded_in_code"
    CURRENCIES ||--o{ FAILED_PAYMENT_ATTEMPTS : "attempted_in_code"
```

### Module F: Global Reference Data (`currencies`, `countries`, `cities`)

- **`clinic_core.currencies`**: ISO-4217 currency catalog (`code`, `numeric_code`, bilingual `name`/`name_ar`, `symbol`/`symbol_ar`, `symbol_position`, `decimal_digits` 0–4, `is_default` enforced by partial unique index `currencies_single_default_uq`, `is_active`, `display_order`). Referenced by `countries.default_currency_id`, `tenants.default_currency_id`, and all 6 platform billing tables via `currency -> currencies.code`.
- **`clinic_core.countries`**: ISO-3166-1 country catalog (`iso2`, `iso3`, `numeric_code`, bilingual `name`/`name_ar`, `native_name`, E.164 `phone_code`, `flag_emoji`, `region`, `subregion`, `default_currency_id`, `default_timezone`, optional center `latitude`/`longitude` `DECIMAL(9,6)`).
- **`clinic_core.cities`**: City catalog per country (`country_id`, unique `(country_id, slug)`, bilingual `name`/`name_ar`, optional `state_region`/`state_region_ar`, required `latitude` `[-90, 90]` & `longitude` `[-180, 180]` `DECIMAL(9,6)` with `CHECK` constraints and composite `(latitude, longitude)` index, `timezone`, `postal_code_prefix`, `is_capital`).
- **Consistency Guard**: `clinic_core.enforce_city_matches_country()` trigger on `tenants` and `tenant_registrations` auto-fills `country_id` from `city_id` or rejects mismatched `(country_id, city_id)` pairs.

---

## 2. Tenant Registry & Lifecycle State Machine

`clinic_core.tenants` is the authoritative registry mapping every approved tenant organization to its isolated PostgreSQL schema:

- **Core Identifiers**: `id` (UUID), `tenant_code` (unique e.g. `TNT-0001`), `slug` (unique URL/subdomain identifier), `custom_domain` (optional verified host), `tenant_name`, `owner_user_id` (FK -> `clinic_core.users.id`), `schema_name` (unique `VARCHAR(63)`, `NULL` while `pending_approval`, **immutable** once provisioned).
- **Lifecycle Status Columns**:
  - `status`: `pending_approval` -> `provisioning` -> `active` <-> `suspended` (or `rejected` / `archived`).
  - `approval_status`: `pending` -> `info_requested` <-> `approved` | `rejected`.
  - `provisioning_status`: `not_started` -> `queued` -> `running` -> `completed` | `failed`.
  - `subscription_status`: `pending_approval` | `trial` | `active` | `past_due` | `grace_period` | `expired` | `suspended` | `cancelled`.
- **Audit Timestamps**: `created_at`, `approved_at`, `provisioned_at`, `activated_at`, `suspended_at`, `created_by`, `updated_at`.

### Schema Naming Rules ([schema-guard.ts](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/src/lib/db/schema-guard.ts))

- Pattern: `^[a-z][a-z0-9_]{0,48}_clinic_schema$` (max 63 bytes, PostgreSQL `NAMEDATALEN` compliant).
- Normalization strips diacritics, converts to lowercase ASCII, replaces separators with `_`, strips unsupported characters, prefixes `t_` if numeric or reserved, reserves 5 bytes for collision suffixes (`_2`, `_3`, ...), and rejects all system/reserved schema names (`public`, `clinic_core`, `auth`, `storage`, `realtime`, `vault`, `pg_*`, `supabase_*`).

---

## 3. Tenant Schema Template Catalog (`{tenant}_clinic_schema`)

Prisma source of truth: [tenant.prisma](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/tenant.prisma) -> generated client in `src/generated/prisma-tenant`.
SQL template: [0001_initial_tenant_schema.sql](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/prisma/tenant-migrations/0001_initial_tenant_schema.sql).

### 61 Tables & 17 Tenant-Local Enums

| Domain | Tables |
|---|---|
| **Tenant Config & Migrations (2)** | `tenant_configuration` (branding, default branch, currency, timezone, locale, date/time formats, enabled modules, operational settings, notification preferences), `schema_migrations` |
| **Organization & Staff (6)** | `clinics`, `branches`, `clinic_branches`, `profiles` *(tenant-local mirror)*, `profile_branches`, `doctor_specialties` |
| **Patients & EHR (6)** | `patients`, `patient_allergies`, `patient_conditions`, `patient_guardians`, `patient_body_charts`, `document_sequences` |
| **Appointments & Clinical (5)** | `appointments`, `appointment_reviews`, `encounters`, `medical_records`, `medical_files` |
| **Diagnostics & Files (3)** | `lab_orders`, `lab_results`, `file_storage` |
| **Medications & Pharmacy (14)** | `medications`, `prescriptions`, `prescription_items`, `suppliers`, `medication_batches`, `pharmacy_inventory`, `pharmacy_sales`, `pharmacy_sale_items`, `prescription_dispenses`, `prescription_dispense_items`, `purchase_orders`, `purchase_order_items`, `stock_movements`, `stock_transfers`, `stock_transfer_items` *(15 tables total)* |
| **Patient Billing & Insurance (8)** | `billing_catalog_items`, `invoices`, `invoice_items`, `invoice_history`, `payments`, `insurance_providers`, `patient_insurances`, `insurance_claims` |
| **Messaging & Audit (4)** | `notifications`, `whatsapp_templates`, `whatsapp_messages`, `audit_logs` |
| **Tenant-Local RBAC (12)** | `permission_categories`, `permission_groups`, `permissions`, `roles`, `tenant_roles`, `role_hierarchy`, `role_permissions`, `user_roles`, `user_permissions`, `tenant_permissions`, `role_groups`, `role_group_roles` |

### Intra-Schema Functions, Triggers & Security

- **Functions & Triggers (8)**: `set_updated_at()` (12 tables), `claim_document_number()`, `fn_patients_assign_number()`, `enforce_profile_branch_clinic()`, `enforce_profile_branch_row_clinic()`, `prevent_invoice_delete()`, `prevent_invoice_history_mutation()`, `seed_tenant_default_rbac()` + `trg_clinics_seed_default_rbac`.
- **Security Isolation**: RLS is enabled on all 61 tables as defense-in-depth, and all schema/table/sequence/function privileges are explicitly **revoked from `PUBLIC`, `anon`, and `authenticated`** (zero PostgREST exposure).

---

## 4. Dual Prisma 7 Runtime & PgBouncer Safety

- **Shared Pool ([pool.ts](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/src/lib/db/pool.ts))**: Single `pg.Pool` (`DATABASE_URL`, transaction pooler `:6543`) shared across `prismaCore` and all tenant clients, plus a bounded `getDirectAdminPool()` (`DIRECT_URL`, `:5432`) strictly for DDL provisioning and template migrations.
- **Core Client ([core-prisma.ts](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/src/lib/db/core-prisma.ts))**: `new PrismaPg(sharedPool, { schema: "clinic_core", disposeExternalPool: false })` + transient retry extension.
- **Tenant Clients ([tenant-prisma.ts](file:///e:/web-projects/web-mobile-work-apps/clinic-nextjs/src/lib/db/tenant-prisma.ts))**: Bounded LRU cache (`DEFAULT_MAX_CACHED_TENANT_CLIENTS = 100`) calling `assertValidTenantSchemaName(schemaName)` before instantiating `new PrismaPg(sharedPool, { schema: schemaName, disposeExternalPool: false })`. Prisma emits schema-qualified SQL (`"schema"."table"`) without mutating session `search_path`, ensuring 100% safety under PgBouncer transaction pooling.
