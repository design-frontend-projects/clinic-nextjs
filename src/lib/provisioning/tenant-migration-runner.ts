import type { PoolClient } from "pg";
import { getDirectAdminPool } from "@/lib/db/pool";
import {
  assertValidTenantSchemaName,
  quotePgIdent,
} from "@/lib/db/schema-guard";
import {
  getLatestTenantMigrationVersion,
  getTenantMigrations,
  renderTenantMigrationSql,
  type TenantMigrationDescriptor,
} from "@/lib/provisioning/migration-manifest";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): string {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw new Error(`Invalid UUID for ${label}: "${String(value)}"`);
  }
  return value.toLowerCase();
}

function truncateErrorMessage(err: unknown, maxLength = 2000): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > maxLength ? `${msg.slice(0, maxLength - 3)}...` : msg;
}

export interface TenantMigrationRunResult {
  readonly tenantId: string;
  readonly schemaName: string;
  readonly appliedVersions: readonly string[];
  readonly skippedVersions: readonly string[];
  readonly currentVersion: string | null;
}

export interface FleetTenantMigrationOutcome {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly tenantName: string;
  readonly schemaName: string;
  readonly status: "upgraded" | "up_to_date" | "failed" | "dry_run_pending";
  readonly appliedVersions: readonly string[];
  readonly pendingVersions: readonly string[];
  readonly currentVersion: string | null;
  readonly error?: string;
}

export interface FleetMigrationReport {
  readonly total: number;
  readonly upgraded: number;
  readonly upToDate: number;
  readonly failed: number;
  readonly dryRun: boolean;
  readonly targetVersion: string;
  readonly results: readonly FleetTenantMigrationOutcome[];
}

/**
 * Synchronize `clinic_core.tenant_migration_versions` with the authoritative
 * `prisma/tenant-migrations/` manifest. Rejects silent checksum drift unless
 * `allowChecksumUpdate` is explicitly enabled.
 */
export async function syncMigrationVersionsRegistry(
  client: PoolClient,
  options: { allowChecksumUpdate?: boolean } = {},
): Promise<readonly TenantMigrationDescriptor[]> {
  const migrations = getTenantMigrations();

  const existingRes = await client.query<{
    version: string;
    checksum: string;
  }>(
    `SELECT "version", "checksum"
       FROM clinic_core."tenant_migration_versions"`,
  );
  const existingMap = new Map(
    existingRes.rows.map((row) => [row.version, row.checksum]),
  );

  for (const migration of migrations) {
    const previousChecksum = existingMap.get(migration.version);
    if (
      previousChecksum &&
      previousChecksum !== migration.checksum &&
      !options.allowChecksumUpdate
    ) {
      throw new Error(
        `Checksum drift detected for tenant migration "${migration.version}" (${migration.filename}): registry has ${previousChecksum}, disk has ${migration.checksum}.`,
      );
    }

    await client.query(
      `INSERT INTO clinic_core."tenant_migration_versions" ("version", "name", "checksum", "is_active")
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT ("version") DO UPDATE SET
         "name" = EXCLUDED."name",
         "checksum" = EXCLUDED."checksum",
         "is_active" = TRUE`,
      [migration.version, migration.name, migration.checksum],
    );
  }

  return migrations;
}

/**
 * Resolve all manifest migrations up to `targetVersion` (or latest).
 */
export function selectMigrationsUpToVersion(
  migrations: readonly TenantMigrationDescriptor[],
  targetVersion?: string,
): readonly TenantMigrationDescriptor[] {
  if (!targetVersion) {
    return migrations;
  }
  const targetIndex = migrations.findIndex((m) => m.version === targetVersion);
  if (targetIndex === -1) {
    throw new Error(
      `Target tenant migration version "${targetVersion}" was not found in manifest.`,
    );
  }
  return migrations.slice(0, targetIndex + 1);
}

/**
 * Apply all pending versioned tenant migrations to a single tenant schema
 * under a per-schema PostgreSQL advisory lock on a direct connection.
 */
export async function applyPendingTenantMigrations(
  client: PoolClient,
  params: {
    readonly tenantId: string;
    readonly schemaName: string;
    readonly targetVersion?: string;
  },
): Promise<TenantMigrationRunResult> {
  const safeTenantId = assertUuid(params.tenantId, "tenantId");
  const validatedSchema = assertValidTenantSchemaName(params.schemaName);
  const schemaIdent = quotePgIdent(validatedSchema);
  const lockKey = `tenant_schema_migration:${validatedSchema}`;

  await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [lockKey]);
  try {
    const allMigrations = await syncMigrationVersionsRegistry(client);
    const targetMigrations = selectMigrationsUpToVersion(
      allMigrations,
      params.targetVersion,
    );

    const appliedRes = await client.query<{
      version: string;
      checksum: string;
    }>(
      `SELECT "version", "checksum"
         FROM clinic_core."tenant_applied_migrations"
        WHERE "tenant_id" = $1::uuid
          AND "status" = 'applied'::clinic_core."TenantMigrationStatus"`,
      [safeTenantId],
    );
    const appliedSet = new Set(appliedRes.rows.map((row) => row.version));

    const appliedVersions: string[] = [];
    const skippedVersions: string[] = [];

    for (const migration of targetMigrations) {
      if (appliedSet.has(migration.version)) {
        skippedVersions.push(migration.version);
        continue;
      }

      const renderedSql = renderTenantMigrationSql(migration, validatedSchema);
      const startedAt = Date.now();

      await client.query(
        `INSERT INTO clinic_core."tenant_applied_migrations" (
           "tenant_id", "schema_name", "version", "checksum", "status", "error_message"
         )
         VALUES ($1::uuid, $2, $3, $4, 'applying'::clinic_core."TenantMigrationStatus", NULL)
         ON CONFLICT ("tenant_id", "version") DO UPDATE SET
           "schema_name" = EXCLUDED."schema_name",
           "checksum" = EXCLUDED."checksum",
           "status" = 'applying'::clinic_core."TenantMigrationStatus",
           "applied_at" = CURRENT_TIMESTAMP,
           "error_message" = NULL`,
        [safeTenantId, validatedSchema, migration.version, migration.checksum],
      );

      await client.query("BEGIN");
      try {
        await client.query(renderedSql);
        const durationMs = Date.now() - startedAt;

        await client.query(
          `INSERT INTO ${schemaIdent}."schema_migrations" ("version", "name", "checksum", "duration_ms")
           VALUES ($1, $2, $3, $4)
           ON CONFLICT ("version") DO UPDATE SET
             "name" = EXCLUDED."name",
             "checksum" = EXCLUDED."checksum",
             "duration_ms" = EXCLUDED."duration_ms"`,
          [migration.version, migration.name, migration.checksum, durationMs],
        );

        await client.query(
          `UPDATE clinic_core."tenant_applied_migrations"
              SET "status" = 'applied'::clinic_core."TenantMigrationStatus",
                  "duration_ms" = $3,
                  "applied_at" = CURRENT_TIMESTAMP,
                  "error_message" = NULL
            WHERE "tenant_id" = $1::uuid
              AND "version" = $2`,
          [safeTenantId, migration.version, durationMs],
        );

        await client.query("COMMIT");
        appliedVersions.push(migration.version);
        appliedSet.add(migration.version);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        const durationMs = Date.now() - startedAt;
        const message = truncateErrorMessage(err);

        await client
          .query(
            `UPDATE clinic_core."tenant_applied_migrations"
                SET "status" = 'failed'::clinic_core."TenantMigrationStatus",
                    "duration_ms" = $3,
                    "error_message" = $4
              WHERE "tenant_id" = $1::uuid
                AND "version" = $2`,
            [safeTenantId, migration.version, durationMs, message],
          )
          .catch(() => {});

        throw err;
      }
    }

    const latestAppliedVersion =
      appliedVersions[appliedVersions.length - 1] ??
      skippedVersions[skippedVersions.length - 1] ??
      null;

    if (appliedVersions.length > 0 && latestAppliedVersion) {
      await client.query(
        `UPDATE clinic_core."tenants"
            SET "schema_version" = $2
          WHERE "id" = $1::uuid`,
        [safeTenantId, latestAppliedVersion],
      );
    }

    return {
      tenantId: safeTenantId,
      schemaName: validatedSchema,
      appliedVersions,
      skippedVersions,
      currentVersion: latestAppliedVersion,
    };
  } finally {
    await client
      .query(`SELECT pg_advisory_unlock(hashtext($1))`, [lockKey])
      .catch(() => {});
  }
}

/**
 * Upgrade all provisioned tenant schemas (or a filtered subset) to the target
 * template migration version. Failures on individual tenants are isolated,
 * recorded, and audited without halting the rest of the fleet.
 */
export async function upgradeAllProvisionedTenants(
  options: {
    readonly targetVersion?: string;
    readonly tenantIds?: readonly string[];
    readonly dryRun?: boolean;
  } = {},
): Promise<FleetMigrationReport> {
  const dryRun = Boolean(options.dryRun);
  const allMigrations = getTenantMigrations();
  const targetVersion =
    options.targetVersion ?? getLatestTenantMigrationVersion();
  const targetMigrations = selectMigrationsUpToVersion(
    allMigrations,
    targetVersion,
  );

  const safeTenantIds = options.tenantIds?.map((id) =>
    assertUuid(id, "tenantId"),
  );

  const pool = getDirectAdminPool();
  const client = await pool.connect();

  try {
    if (!dryRun) {
      await syncMigrationVersionsRegistry(client);
    }

    const tenantQuery =
      safeTenantIds && safeTenantIds.length > 0
        ? `SELECT "id", "tenant_code", "tenant_name", "schema_name", "schema_version"
             FROM clinic_core."tenants"
            WHERE "provisioning_status" = 'completed'::clinic_core."TenantProvisioningStatus"
              AND "schema_name" IS NOT NULL
              AND "id" = ANY($1::uuid[])
            ORDER BY "created_at" ASC`
        : `SELECT "id", "tenant_code", "tenant_name", "schema_name", "schema_version"
             FROM clinic_core."tenants"
            WHERE "provisioning_status" = 'completed'::clinic_core."TenantProvisioningStatus"
              AND "schema_name" IS NOT NULL
            ORDER BY "created_at" ASC`;

    const tenantsRes = await client.query<{
      id: string;
      tenant_code: string;
      tenant_name: string;
      schema_name: string;
      schema_version: string | null;
    }>(tenantQuery, safeTenantIds && safeTenantIds.length > 0 ? [safeTenantIds] : []);

    const results: FleetTenantMigrationOutcome[] = [];
    let upgraded = 0;
    let upToDate = 0;
    let failed = 0;

    for (const tenant of tenantsRes.rows) {
      let validatedSchema: string;
      try {
        validatedSchema = assertValidTenantSchemaName(tenant.schema_name);
      } catch (err) {
        failed += 1;
        results.push({
          tenantId: tenant.id,
          tenantCode: tenant.tenant_code,
          tenantName: tenant.tenant_name,
          schemaName: tenant.schema_name,
          status: "failed",
          appliedVersions: [],
          pendingVersions: [],
          currentVersion: tenant.schema_version,
          error: truncateErrorMessage(err),
        });
        continue;
      }

      if (dryRun) {
        const appliedRes = await client.query<{ version: string }>(
          `SELECT "version"
             FROM clinic_core."tenant_applied_migrations"
            WHERE "tenant_id" = $1::uuid
              AND "status" = 'applied'::clinic_core."TenantMigrationStatus"`,
          [tenant.id],
        );
        const appliedSet = new Set(appliedRes.rows.map((r) => r.version));
        const pendingVersions = targetMigrations
          .filter((m) => !appliedSet.has(m.version))
          .map((m) => m.version);

        if (pendingVersions.length === 0) {
          upToDate += 1;
        }
        results.push({
          tenantId: tenant.id,
          tenantCode: tenant.tenant_code,
          tenantName: tenant.tenant_name,
          schemaName: validatedSchema,
          status: pendingVersions.length === 0 ? "up_to_date" : "dry_run_pending",
          appliedVersions: [],
          pendingVersions,
          currentVersion: tenant.schema_version,
        });
        continue;
      }

      try {
        const runResult = await applyPendingTenantMigrations(client, {
          tenantId: tenant.id,
          schemaName: validatedSchema,
          targetVersion,
        });

        if (runResult.appliedVersions.length === 0) {
          upToDate += 1;
          results.push({
            tenantId: tenant.id,
            tenantCode: tenant.tenant_code,
            tenantName: tenant.tenant_name,
            schemaName: validatedSchema,
            status: "up_to_date",
            appliedVersions: [],
            pendingVersions: [],
            currentVersion: runResult.currentVersion,
          });
        } else {
          upgraded += 1;
          await client
            .query(
              `INSERT INTO clinic_core."platform_audit_logs" (
                 "tenant_id", "action", "entity_type", "entity_id", "new_values"
               )
               VALUES ($1::uuid, 'TENANT_SCHEMA_UPGRADED', 'tenants', $1::uuid, $2::jsonb)`,
              [
                tenant.id,
                JSON.stringify({
                  schema_name: validatedSchema,
                  applied_versions: runResult.appliedVersions,
                  current_version: runResult.currentVersion,
                }),
              ],
            )
            .catch(() => {});

          results.push({
            tenantId: tenant.id,
            tenantCode: tenant.tenant_code,
            tenantName: tenant.tenant_name,
            schemaName: validatedSchema,
            status: "upgraded",
            appliedVersions: runResult.appliedVersions,
            pendingVersions: [],
            currentVersion: runResult.currentVersion,
          });
        }
      } catch (err) {
        failed += 1;
        const message = truncateErrorMessage(err);
        await client
          .query(
            `INSERT INTO clinic_core."platform_audit_logs" (
               "tenant_id", "action", "entity_type", "entity_id", "new_values"
             )
             VALUES ($1::uuid, 'TENANT_SCHEMA_UPGRADE_FAILED', 'tenants', $1::uuid, $2::jsonb)`,
            [
              tenant.id,
              JSON.stringify({
                schema_name: validatedSchema,
                target_version: targetVersion,
                error: message,
              }),
            ],
          )
          .catch(() => {});

        results.push({
          tenantId: tenant.id,
          tenantCode: tenant.tenant_code,
          tenantName: tenant.tenant_name,
          schemaName: validatedSchema,
          status: "failed",
          appliedVersions: [],
          pendingVersions: [],
          currentVersion: tenant.schema_version,
          error: message,
        });
      }
    }

    return {
      total: tenantsRes.rows.length,
      upgraded,
      upToDate,
      failed,
      dryRun,
      targetVersion,
      results,
    };
  } finally {
    client.release();
  }
}
