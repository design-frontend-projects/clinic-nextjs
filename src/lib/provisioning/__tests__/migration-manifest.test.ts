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
    expect(migrations.length).toBeGreaterThanOrEqual(1);
    expect(migrations[0].version).toBe("0001");
    expect(migrations[0].name).toBe("initial_tenant_schema");
    expect(migrations[0].checksum).toMatch(/^[a-f0-9]{64}$/);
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
