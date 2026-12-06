import type { PoolClient } from "pg";
import {
  assertValidTenantSchemaName,
  quotePgIdent,
} from "@/lib/db/schema-guard";
import {
  getLatestTenantMigrationVersion,
  getTenantMigrations,
} from "@/lib/provisioning/migration-manifest";

export const CRITICAL_TENANT_TABLES = [
  "clinics",
  "branches",
  "clinic_branches",
  "profiles",
  "profile_branches",
  "patients",
  "appointments",
  "encounters",
  "invoices",
  "payments",
  "roles",
  "permissions",
  "user_roles",
  "role_permissions",
  "tenant_configuration",
  "schema_migrations",
] as const;

export const MIN_EXPECTED_TENANT_TABLES = 61;

export const REQUIRED_TENANT_SECURITY_FUNCTIONS = [
  "current_profile_id",
  "is_tenant_admin",
  "is_active_tenant_staff",
  "user_has_clinic_access",
  "user_is_patient",
] as const;

export const REQUIRED_TENANT_BUSINESS_FUNCTIONS = [
  "set_updated_at",
  "claim_document_number",
  "fn_patients_assign_number",
  "enforce_profile_branch_clinic",
  "enforce_profile_branch_row_clinic",
  "prevent_invoice_delete",
  "prevent_invoice_history_mutation",
  "seed_tenant_default_rbac",
  "trg_fn_clinics_seed_default_rbac",
] as const;

export interface SchemaVerificationOptions {
  readonly expectedVersion?: string;
  readonly requireOperationalSeed?: boolean;
}

export interface SchemaVerificationResult {
  readonly ok: boolean;
  readonly schemaName: string;
  readonly expectedVersion: string;
  readonly appliedVersion: string | null;
  readonly checksumMatched: boolean;
  readonly tableCount: number;
  readonly missingCriticalTables: readonly string[];
  readonly rlsDisabledTables: readonly string[];
  readonly tablesWithoutPolicies: readonly string[];
  readonly permissiveTruePolicies: readonly string[];
  readonly missingFunctions: readonly string[];
  readonly mutableSearchPathFunctions: readonly string[];
  readonly exposedGrantsCount: number;
  readonly hasDefaultConfig: boolean;
  readonly hasPrimaryClinic: boolean;
  readonly hasPrimaryBranch: boolean;
  readonly hasOwnerProfile: boolean;
  readonly hasOwnerRbacRole: boolean;
  readonly errors: readonly string[];
}

function failResult(
  schemaName: string,
  expectedVersion: string,
  errors: readonly string[],
): SchemaVerificationResult {
  return {
    ok: false,
    schemaName,
    expectedVersion,
    appliedVersion: null,
    checksumMatched: false,
    tableCount: 0,
    missingCriticalTables: [...CRITICAL_TENANT_TABLES],
    rlsDisabledTables: [],
    tablesWithoutPolicies: [],
    permissiveTruePolicies: [],
    missingFunctions: [],
    mutableSearchPathFunctions: [],
    exposedGrantsCount: 0,
    hasDefaultConfig: false,
    hasPrimaryClinic: false,
    hasPrimaryBranch: false,
    hasOwnerProfile: false,
    hasOwnerRbacRole: false,
    errors,
  };
}

/**
 * Verify structural integrity, security isolation (RLS + zero PUBLIC/anon/
 * authenticated grants), migration ledger checksum, default configuration,
 * and optional operational seed state for a provisioned tenant schema.
 */
export async function verifyTenantSchema(
  client: PoolClient,
  schemaName: string,
  options: SchemaVerificationOptions = {},
): Promise<SchemaVerificationResult> {
  const validatedSchema = assertValidTenantSchemaName(schemaName);
  const schemaIdent = quotePgIdent(validatedSchema);

  const migrations = getTenantMigrations();
  const expectedVersion =
    options.expectedVersion ?? getLatestTenantMigrationVersion();
  const expectedMigration = migrations.find(
    (m) => m.version === expectedVersion,
  );
  if (!expectedMigration) {
    throw new Error(
      `Unknown expected tenant migration version: "${expectedVersion}"`,
    );
  }

  const schemaRes = await client.query<{ schema_name: string }>(
    `SELECT schema_name FROM information_schema.schemata WHERE schema_name = $1`,
    [validatedSchema],
  );
  if (schemaRes.rows.length === 0) {
    return failResult(validatedSchema, expectedVersion, [
      `Schema "${validatedSchema}" does not exist in database.`,
    ]);
  }

  const errors: string[] = [];

  const tablesRes = await client.query<{
    tablename: string;
    rowsecurity: boolean;
  }>(
    `SELECT tablename, rowsecurity
       FROM pg_tables
      WHERE schemaname = $1
      ORDER BY tablename ASC`,
    [validatedSchema],
  );

  const tableSet = new Set(tablesRes.rows.map((r) => r.tablename));
  const tableCount = tablesRes.rows.length;
  const missingCriticalTables = CRITICAL_TENANT_TABLES.filter(
    (t) => !tableSet.has(t),
  );
  const rlsDisabledTables = tablesRes.rows
    .filter((r) => !r.rowsecurity)
    .map((r) => r.tablename);

  if (tableCount < MIN_EXPECTED_TENANT_TABLES) {
    errors.push(
      `Expected at least ${MIN_EXPECTED_TENANT_TABLES} tables in "${validatedSchema}", found ${tableCount}.`,
    );
  }
  if (missingCriticalTables.length > 0) {
    errors.push(
      `Missing critical tenant tables in "${validatedSchema}": ${missingCriticalTables.join(", ")}.`,
    );
  }
  if (rlsDisabledTables.length > 0) {
    errors.push(
      `RLS is disabled on tables in "${validatedSchema}": ${rlsDisabledTables.join(", ")}.`,
    );
  }

  const grantsRes = await client.query<{ total_exposed: string }>(
    `SELECT (
       (SELECT count(*)::bigint
          FROM information_schema.role_table_grants
         WHERE table_schema = $1
           AND grantee IN ('PUBLIC', 'anon', 'authenticated'))
       + CASE WHEN has_schema_privilege('anon', $1, 'USAGE') THEN 1 ELSE 0 END
       + CASE WHEN has_schema_privilege('authenticated', $1, 'USAGE') THEN 1 ELSE 0 END
       + CASE WHEN has_schema_privilege('public', $1, 'USAGE') THEN 1 ELSE 0 END
     )::bigint AS total_exposed`,
    [validatedSchema],
  );
  const exposedGrantsCount = Number(grantsRes.rows[0]?.total_exposed ?? 0);
  if (exposedGrantsCount > 0) {
    errors.push(
      `Schema "${validatedSchema}" has ${exposedGrantsCount} exposed privilege grant(s) to PUBLIC/anon/authenticated.`,
    );
  }

  let tablesWithoutPolicies: string[] = [];
  let permissiveTruePolicies: string[] = [];
  let missingFunctions: string[] = [];
  let mutableSearchPathFunctions: string[] = [];

  if (Number.parseInt(expectedVersion, 10) >= 2) {
    const policiesRes = await client.query<{
      tablename: string;
      policyname: string;
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT tablename, policyname, qual, with_check
         FROM pg_policies
        WHERE schemaname = $1
        ORDER BY tablename ASC, policyname ASC`,
      [validatedSchema],
    );

    const coveredTables = new Set(policiesRes.rows.map((r) => r.tablename));
    tablesWithoutPolicies = tablesRes.rows
      .map((r) => r.tablename)
      .filter((t) => !coveredTables.has(t));

    if (tablesWithoutPolicies.length > 0) {
      errors.push(
        `Tables without RLS policies in "${validatedSchema}": ${tablesWithoutPolicies.join(", ")}.`,
      );
    }

    permissiveTruePolicies = policiesRes.rows
      .filter((r) => {
        const q = (r.qual ?? "").trim().toLowerCase();
        const wc = (r.with_check ?? "").trim().toLowerCase();
        return q === "true" || wc === "true";
      })
      .map((r) => `${r.tablename}.${r.policyname}`);

    if (permissiveTruePolicies.length > 0) {
      errors.push(
        `Overly permissive USING/WITH CHECK (true) RLS policies in "${validatedSchema}": ${permissiveTruePolicies.join(", ")}.`,
      );
    }

    const procsRes = await client.query<{
      proname: string;
      proconfig: string[] | null;
    }>(
      `SELECT p.proname, p.proconfig
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1
        ORDER BY p.proname ASC`,
      [validatedSchema],
    );

    const presentProcs = new Set(procsRes.rows.map((r) => r.proname));
    const requiredProcs = [
      ...REQUIRED_TENANT_SECURITY_FUNCTIONS,
      ...REQUIRED_TENANT_BUSINESS_FUNCTIONS,
    ];
    missingFunctions = requiredProcs.filter((fn) => !presentProcs.has(fn));

    if (missingFunctions.length > 0) {
      errors.push(
        `Missing required tenant functions in "${validatedSchema}": ${missingFunctions.join(", ")}.`,
      );
    }

    mutableSearchPathFunctions = procsRes.rows
      .filter(
        (r) =>
          !Array.isArray(r.proconfig) ||
          !r.proconfig.some((cfg) => cfg.startsWith("search_path=")),
      )
      .map((r) => r.proname);

    if (mutableSearchPathFunctions.length > 0) {
      errors.push(
        `Tenant functions with mutable search_path in "${validatedSchema}": ${mutableSearchPathFunctions.join(", ")}.`,
      );
    }
  }

  let appliedVersion: string | null = null;
  let checksumMatched = false;
  if (tableSet.has("schema_migrations")) {
    const migRes = await client.query<{ version: string; checksum: string }>(
      `SELECT "version", "checksum"
         FROM ${schemaIdent}."schema_migrations"
        WHERE "version" = $1
        LIMIT 1`,
      [expectedVersion],
    );
    const migRow = migRes.rows[0];
    if (!migRow) {
      errors.push(
        `Migration version "${expectedVersion}" is not recorded in ${validatedSchema}.schema_migrations.`,
      );
    } else {
      appliedVersion = migRow.version;
      checksumMatched = migRow.checksum === expectedMigration.checksum;
      if (!checksumMatched) {
        errors.push(
          `Checksum mismatch for ${validatedSchema}.schema_migrations@${expectedVersion}: expected ${expectedMigration.checksum}, got ${migRow.checksum}.`,
        );
      }
    }
  }

  let hasDefaultConfig = false;
  if (tableSet.has("tenant_configuration")) {
    const cfgRes = await client.query<{ cnt: string }>(
      `SELECT count(*)::bigint AS cnt
         FROM ${schemaIdent}."tenant_configuration"
        WHERE "singleton_key" = 'default'`,
    );
    hasDefaultConfig = Number(cfgRes.rows[0]?.cnt ?? 0) > 0;
    if (!hasDefaultConfig) {
      errors.push(
        `Default tenant_configuration singleton row is missing in "${validatedSchema}".`,
      );
    }
  }

  let hasPrimaryClinic = false;
  let hasPrimaryBranch = false;
  let hasOwnerProfile = false;
  let hasOwnerRbacRole = false;

  const requireOperationalSeed = options.requireOperationalSeed ?? true;
  if (requireOperationalSeed) {
    if (tableSet.has("clinics")) {
      const clinicRes = await client.query<{
        primary_cnt: string;
        any_cnt: string;
      }>(
        `SELECT count(*) FILTER (WHERE "is_primary" = TRUE)::bigint AS primary_cnt,
                count(*)::bigint AS any_cnt
           FROM ${schemaIdent}."clinics"`,
      );
      const primaryCnt = Number(clinicRes.rows[0]?.primary_cnt ?? 0);
      const anyCnt = Number(clinicRes.rows[0]?.any_cnt ?? 0);
      hasPrimaryClinic = primaryCnt > 0 || anyCnt > 0;
      if (!hasPrimaryClinic) {
        errors.push(`No clinic row found in "${validatedSchema}.clinics".`);
      }
    }

    if (tableSet.has("clinic_branches")) {
      const branchRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::bigint AS cnt
           FROM ${schemaIdent}."clinic_branches"
          WHERE "is_primary" = TRUE`,
      );
      hasPrimaryBranch = Number(branchRes.rows[0]?.cnt ?? 0) > 0;
      if (!hasPrimaryBranch) {
        errors.push(
          `No primary branch link found in "${validatedSchema}.clinic_branches".`,
        );
      }
    }

    if (tableSet.has("profiles")) {
      const ownerRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::bigint AS cnt
           FROM ${schemaIdent}."profiles"
          WHERE "is_owner" = TRUE
            AND "status" = 'active'::${schemaIdent}."UserStatus"`,
      );
      hasOwnerProfile = Number(ownerRes.rows[0]?.cnt ?? 0) > 0;
      if (!hasOwnerProfile) {
        errors.push(
          `No active owner profile found in "${validatedSchema}.profiles".`,
        );
      }
    }

    if (
      tableSet.has("user_roles") &&
      tableSet.has("roles") &&
      tableSet.has("profiles")
    ) {
      const rbacRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::bigint AS cnt
           FROM ${schemaIdent}."user_roles" ur
           JOIN ${schemaIdent}."roles" r ON r."id" = ur."role_id"
           JOIN ${schemaIdent}."profiles" p ON p."id" = ur."profile_id"
          WHERE p."is_owner" = TRUE
            AND r."name" IN ('Tenant Owner', 'Super Admin')
            AND ur."is_active" = TRUE
            AND ur."deleted_at" IS NULL`,
      );
      hasOwnerRbacRole = Number(rbacRes.rows[0]?.cnt ?? 0) > 0;
      if (!hasOwnerRbacRole) {
        errors.push(
          `Owner profile lacks active 'Tenant Owner' or 'Super Admin' RBAC role assignment in "${validatedSchema}".`,
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    schemaName: validatedSchema,
    expectedVersion,
    appliedVersion,
    checksumMatched,
    tableCount,
    missingCriticalTables,
    rlsDisabledTables,
    tablesWithoutPolicies,
    permissiveTruePolicies,
    missingFunctions,
    mutableSearchPathFunctions,
    exposedGrantsCount,
    hasDefaultConfig,
    hasPrimaryClinic,
    hasPrimaryBranch,
    hasOwnerProfile,
    hasOwnerRbacRole,
    errors,
  };
}
