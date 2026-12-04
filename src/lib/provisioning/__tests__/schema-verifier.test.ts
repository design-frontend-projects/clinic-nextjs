import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  CRITICAL_TENANT_TABLES,
  MIN_EXPECTED_TENANT_TABLES,
  verifyTenantSchema,
} from "@/lib/provisioning/schema-verifier";
import { getTenantMigrations } from "@/lib/provisioning/migration-manifest";

function buildFullTableList(): Array<{ tablename: string; rowsecurity: boolean }> {
  const rows: Array<{ tablename: string; rowsecurity: boolean }> =
    CRITICAL_TENANT_TABLES.map((name) => ({
      tablename: name,
      rowsecurity: true,
    }));
  while (rows.length < MIN_EXPECTED_TENANT_TABLES) {
    rows.push({
      tablename: `extra_table_${rows.length}`,
      rowsecurity: true,
    });
  }
  return rows;
}

function createMockClient(
  overrides: {
    schemaExists?: boolean;
    tables?: Array<{ tablename: string; rowsecurity: boolean }>;
    exposedGrants?: number;
    checksum?: string | null;
    defaultConfigCount?: number;
    primaryClinicCount?: number;
    primaryBranchCount?: number;
    ownerProfileCount?: number;
    ownerRbacCount?: number;
  } = {},
): PoolClient {
  const latestChecksum = getTenantMigrations()[0].checksum;
  const schemaExists = overrides.schemaExists ?? true;
  const tables = overrides.tables ?? buildFullTableList();
  const exposedGrants = overrides.exposedGrants ?? 0;
  const checksum =
    overrides.checksum === undefined ? latestChecksum : overrides.checksum;
  const defaultConfigCount = overrides.defaultConfigCount ?? 1;
  const primaryClinicCount = overrides.primaryClinicCount ?? 1;
  const primaryBranchCount = overrides.primaryBranchCount ?? 1;
  const ownerProfileCount = overrides.ownerProfileCount ?? 1;
  const ownerRbacCount = overrides.ownerRbacCount ?? 1;

  const query = vi.fn(async (sql: string) => {
    if (sql.includes("FROM information_schema.schemata")) {
      return { rows: schemaExists ? [{ schema_name: "demo_clinic_schema" }] : [] };
    }
    if (sql.includes("FROM pg_tables")) {
      return { rows: tables };
    }
    if (sql.includes("AS total_exposed")) {
      return { rows: [{ total_exposed: String(exposedGrants) }] };
    }
    if (sql.includes('FROM "demo_clinic_schema"."schema_migrations"')) {
      return {
        rows: checksum
          ? [{ version: "0001", checksum }]
          : [],
      };
    }
    if (sql.includes('FROM "demo_clinic_schema"."tenant_configuration"')) {
      return { rows: [{ cnt: String(defaultConfigCount) }] };
    }
    if (sql.includes('FROM "demo_clinic_schema"."clinics"')) {
      return {
        rows: [
          {
            primary_cnt: String(primaryClinicCount),
            any_cnt: String(primaryClinicCount),
          },
        ],
      };
    }
    if (sql.includes('FROM "demo_clinic_schema"."clinic_branches"')) {
      return { rows: [{ cnt: String(primaryBranchCount) }] };
    }
    if (sql.includes('FROM "demo_clinic_schema"."profiles"')) {
      return { rows: [{ cnt: String(ownerProfileCount) }] };
    }
    if (sql.includes('FROM "demo_clinic_schema"."user_roles"')) {
      return { rows: [{ cnt: String(ownerRbacCount) }] };
    }
    return { rows: [] };
  });

  return { query } as unknown as PoolClient;
}

describe("verifyTenantSchema", () => {
  it("passes when schema has all 61 tables, RLS enabled, zero exposed grants, matching checksum, config, and owner RBAC seed", async () => {
    const client = createMockClient();
    const res = await verifyTenantSchema(client, "demo_clinic_schema");

    expect(res.ok).toBe(true);
    expect(res.tableCount).toBe(MIN_EXPECTED_TENANT_TABLES);
    expect(res.missingCriticalTables).toEqual([]);
    expect(res.rlsDisabledTables).toEqual([]);
    expect(res.exposedGrantsCount).toBe(0);
    expect(res.checksumMatched).toBe(true);
    expect(res.hasDefaultConfig).toBe(true);
    expect(res.hasPrimaryClinic).toBe(true);
    expect(res.hasPrimaryBranch).toBe(true);
    expect(res.hasOwnerProfile).toBe(true);
    expect(res.hasOwnerRbacRole).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it("fails immediately when the tenant schema does not exist", async () => {
    const client = createMockClient({ schemaExists: false });
    const res = await verifyTenantSchema(client, "demo_clinic_schema");

    expect(res.ok).toBe(false);
    expect(res.errors[0]).toContain("does not exist");
  });

  it("fails cleanly on disabled RLS, exposed grants, checksum mismatch, missing config, and missing owner RBAC", async () => {
    const tables = buildFullTableList();
    tables[0] = { tablename: tables[0].tablename, rowsecurity: false };

    const client = createMockClient({
      tables,
      exposedGrants: 2,
      checksum: "deadbeef".repeat(8),
      defaultConfigCount: 0,
      ownerRbacCount: 0,
    });

    const res = await verifyTenantSchema(client, "demo_clinic_schema");
    expect(res.ok).toBe(false);
    expect(res.rlsDisabledTables).toEqual([tables[0].tablename]);
    expect(res.exposedGrantsCount).toBe(2);
    expect(res.checksumMatched).toBe(false);
    expect(res.hasDefaultConfig).toBe(false);
    expect(res.hasOwnerRbacRole).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(5);
  });
});
