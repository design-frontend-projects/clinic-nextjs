import type { PoolClient } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTenantMigrations } from "@/lib/provisioning/migration-manifest";

const { mockConnect, mockRelease, mockPoolClientQuery } = vi.hoisted(() => ({
  mockConnect: vi.fn(),
  mockRelease: vi.fn(),
  mockPoolClientQuery: vi.fn(),
}));

vi.mock("@/lib/db/pool", () => ({
  getDirectAdminPool: () => ({
    connect: (...args: unknown[]) => mockConnect(...args),
  }),
}));

import {
  applyPendingTenantMigrations,
  syncMigrationVersionsRegistry,
  upgradeAllProvisionedTenants,
} from "@/lib/provisioning/tenant-migration-runner";

const TENANT_ID_1 = "11111111-1111-4111-8111-111111111111";
const TENANT_ID_2 = "22222222-2222-4222-8222-222222222222";

describe("tenant-migration-runner", () => {
  const migrations = getTenantMigrations();
  const initialChecksum = migrations[0].checksum;
  const allVersions = migrations.map((m) => m.version);
  const latestVersion = migrations[migrations.length - 1].version;

  beforeEach(() => {
    vi.clearAllMocks();
    mockConnect.mockResolvedValue({
      query: mockPoolClientQuery,
      release: mockRelease,
    });
  });

  it("rejects silent checksum drift in syncMigrationVersionsRegistry", async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM clinic_core."tenant_migration_versions"')) {
          return {
            rows: [{ version: "0001", checksum: "0".repeat(64) }],
          };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    await expect(syncMigrationVersionsRegistry(client)).rejects.toThrow(
      /Checksum drift detected/,
    );
  });

  it("applies pending migrations under advisory lock and updates tenants.schema_version", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM clinic_core."tenant_migration_versions"')) {
          return {
            rows: migrations.map((m) => ({
              version: m.version,
              checksum: m.checksum,
            })),
          };
        }
        if (sql.includes('FROM clinic_core."tenant_applied_migrations"')) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const result = await applyPendingTenantMigrations(client, {
      tenantId: TENANT_ID_1,
      schemaName: "alpha_clinic_schema",
    });

    expect(result.appliedVersions).toEqual(allVersions);
    expect(result.skippedVersions).toEqual([]);
    expect(result.currentVersion).toBe(latestVersion);
    expect(queries.some((q) => q.includes("pg_advisory_lock"))).toBe(true);
    expect(queries.some((q) => q.includes("pg_advisory_unlock"))).toBe(true);
    expect(queries.some((q) => q.includes('UPDATE clinic_core."tenants"'))).toBe(
      true,
    );
  });

  it("skips already applied versions without executing DDL", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM clinic_core."tenant_migration_versions"')) {
          return {
            rows: migrations.map((m) => ({
              version: m.version,
              checksum: m.checksum,
            })),
          };
        }
        if (sql.includes('FROM clinic_core."tenant_applied_migrations"')) {
          return {
            rows: migrations.map((m) => ({
              version: m.version,
              checksum: m.checksum,
            })),
          };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const result = await applyPendingTenantMigrations(client, {
      tenantId: TENANT_ID_1,
      schemaName: "alpha_clinic_schema",
    });

    expect(result.appliedVersions).toEqual([]);
    expect(result.skippedVersions).toEqual(allVersions);
    expect(queries.some((q) => q.includes("CREATE SCHEMA IF NOT EXISTS"))).toBe(
      false,
    );
  });

  it("rolls back, marks failed in tenant_applied_migrations, and still unlocks advisory lock on SQL failure", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM clinic_core."tenant_migration_versions"')) {
          return { rows: [] };
        }
        if (sql.includes('FROM clinic_core."tenant_applied_migrations"')) {
          return { rows: [] };
        }
        if (sql.includes('CREATE SCHEMA IF NOT EXISTS "alpha_clinic_schema"')) {
          throw new Error("DDL syntax boom");
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    await expect(
      applyPendingTenantMigrations(client, {
        tenantId: TENANT_ID_1,
        schemaName: "alpha_clinic_schema",
      }),
    ).rejects.toThrow("DDL syntax boom");

    expect(queries.some((q) => q === "ROLLBACK")).toBe(true);
    expect(
      queries.some((q) =>
        q.includes(`"status" = 'failed'::clinic_core."TenantMigrationStatus"`),
      ),
    ).toBe(true);
    expect(queries.some((q) => q.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("supports dryRun fleet check and isolates failures per tenant", async () => {
    mockPoolClientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM clinic_core."tenants"')) {
        return {
          rows: [
            {
              id: TENANT_ID_1,
              tenant_code: "TNT-0001",
              tenant_name: "Alpha Clinic",
              schema_name: "alpha_clinic_schema",
              schema_version: "0001",
            },
            {
              id: TENANT_ID_2,
              tenant_code: "TNT-0002",
              tenant_name: "Beta Clinic",
              schema_name: "beta_clinic_schema",
              schema_version: null,
            },
          ],
        };
      }
      if (sql.includes('FROM clinic_core."tenant_applied_migrations"')) {
        const tenantId = params?.[0];
        return {
          rows:
            tenantId === TENANT_ID_1
              ? allVersions.map((version) => ({ version }))
              : [],
        };
      }
      return { rows: [] };
    });

    const dryReport = await upgradeAllProvisionedTenants({ dryRun: true });
    expect(dryReport.total).toBe(2);
    expect(dryReport.upToDate).toBe(1);
    expect(dryReport.failed).toBe(0);
    expect(dryReport.results[0].status).toBe("up_to_date");
    expect(dryReport.results[1].status).toBe("dry_run_pending");
    expect(dryReport.results[1].pendingVersions).toEqual(allVersions);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});
