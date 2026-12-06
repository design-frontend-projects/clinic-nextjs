import { describe, expect, it } from "vitest";
import { InvalidTenantSchemaError } from "@/lib/db/schema-guard";
import {
  getLatestTenantMigrationVersion,
  getTenantMigrations,
  renderTenantMigrationSql,
} from "@/lib/provisioning/migration-manifest";

describe("tenant migration manifest", () => {
  it("discovers versioned tenant migrations with deterministic SHA-256 checksums", () => {
    const migrations = getTenantMigrations({ bypassCache: true });
    expect(migrations.length).toBeGreaterThanOrEqual(2);
    expect(migrations[0].version).toBe("0001");
    expect(migrations[0].name).toBe("initial_tenant_schema");
    expect(migrations[0].checksum).toBe(
      "3f7fd5ee76603f8c7d770c8e4d5e10ccb1fbf80c90d5a79c4b007549cf667cab",
    );
    expect(migrations[1].version).toBe("0002");
    expect(migrations[1].name).toBe("tenant_rls_and_security_hardening");
    expect(migrations[1].checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(getLatestTenantMigrationVersion()).toBe(
      migrations[migrations.length - 1].version,
    );
  });

  it("renders valid schema SQL with zero unresolved placeholders and strict privilege lockdown", () => {
    const [initial] = getTenantMigrations();
    const sql = renderTenantMigrationSql(initial, "bluecare_clinic_schema");

    expect(sql).not.toMatch(/\{\{[^}]+\}\}/);
    expect(sql).toContain('CREATE SCHEMA IF NOT EXISTS "bluecare_clinic_schema"');
    expect(sql).toContain("'bluecare_clinic_schema'");

    const requiredTables = [
      "clinics",
      "branches",
      "clinic_branches",
      "profiles",
      "profile_branches",
      "tenant_configuration",
      "schema_migrations",
      "patients",
      "patient_allergies",
      "patient_conditions",
      "patient_guardians",
      "patient_body_charts",
      "appointments",
      "encounters",
      "invoices",
      "invoice_items",
      "invoice_history",
      "payments",
      "medications",
      "prescriptions",
      "prescription_items",
      "roles",
      "permissions",
      "role_permissions",
      "user_roles",
      "audit_logs",
    ];

    for (const table of requiredTables) {
      expect(sql).toContain(
        `CREATE TABLE IF NOT EXISTS "bluecare_clinic_schema"."${table}"`,
      );
    }

    expect(sql).toContain(
      'REVOKE ALL ON ALL TABLES IN SCHEMA "bluecare_clinic_schema" FROM PUBLIC, anon, authenticated;',
    );
    expect(sql).not.toMatch(/CREATE TABLE[^;]+auth\./i);
    expect(sql).not.toMatch(/CREATE TABLE[^;]+clinic_core\./i);
  });

  it("renders 0002 RLS and security hardening SQL with zero unresolved placeholders or USING (true)", () => {
    const migrations = getTenantMigrations();
    const m0002 = migrations.find((m) => m.version === "0002");
    expect(m0002).toBeDefined();

    const sql = renderTenantMigrationSql(m0002!, "bluecare_clinic_schema");
    expect(sql).not.toMatch(/\{\{[^}]+\}\}/);

    const requiredHelpers = [
      "current_profile_id",
      "is_tenant_admin",
      "is_active_tenant_staff",
      "user_has_clinic_access",
      "user_is_patient",
    ];
    for (const helper of requiredHelpers) {
      expect(sql).toContain(
        `CREATE OR REPLACE FUNCTION "bluecare_clinic_schema".${helper}`,
      );
    }

    expect(sql).toContain(
      `SET search_path = "bluecare_clinic_schema", pg_catalog`,
    );
    const sqlWithoutComments = sql.replace(/--.*$/gm, "");
    expect(sqlWithoutComments).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(sqlWithoutComments).not.toMatch(/WITH\s+CHECK\s*\(\s*true\s*\)/i);
    expect(sql).toContain(
      'REVOKE ALL ON ALL TABLES IN SCHEMA "bluecare_clinic_schema" FROM PUBLIC, anon, authenticated;',
    );
    expect(sql).toContain(
      'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "bluecare_clinic_schema" FROM PUBLIC, anon, authenticated;',
    );
  });

  it("rejects invalid or reserved schema names during template rendering", () => {
    const [initial] = getTenantMigrations();
    expect(() => renderTenantMigrationSql(initial, "public")).toThrow(
      InvalidTenantSchemaError,
    );
    expect(() => renderTenantMigrationSql(initial, "clinic_core")).toThrow(
      InvalidTenantSchemaError,
    );
    expect(() =>
      renderTenantMigrationSql(initial, "bluecare_clinic_schema; DROP TABLE"),
    ).toThrow(InvalidTenantSchemaError);
  });
});
