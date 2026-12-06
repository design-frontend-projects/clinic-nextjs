import { describe, expect, it } from "vitest";
import { InvalidTenantSchemaError } from "@/lib/db/schema-guard";
import {
  buildTenantBackfillSql,
  TENANT_COPY_TABLE_PLAN,
} from "@/lib/provisioning/legacy-tenant-migrator";

describe("legacy-tenant-migrator", () => {
  const validClinicId = "2360717e-a372-4a6a-98aa-53731626dcfe";
  const validOwnerAuthId = "cfeca03c-d0c2-431b-95bf-aabc4f15d588";

  it("rejects invalid or reserved schema names and invalid UUIDs", () => {
    expect(() =>
      buildTenantBackfillSql("public", [validClinicId], validOwnerAuthId),
    ).toThrow(InvalidTenantSchemaError);

    expect(() =>
      buildTenantBackfillSql("clinic_core", [validClinicId], validOwnerAuthId),
    ).toThrow(InvalidTenantSchemaError);

    expect(() =>
      buildTenantBackfillSql("hero_clinic_schema", ["not-a-uuid"], validOwnerAuthId),
    ).toThrow(/Invalid UUID/);

    expect(() =>
      buildTenantBackfillSql("hero_clinic_schema", [validClinicId], "bad-owner"),
    ).toThrow(/Invalid UUID/);
  });

  it("generates non-destructive backfill SQL with user trigger toggles and enum casts", () => {
    const sql = buildTenantBackfillSql(
      "hero_dental_care_clinic_schema",
      [validClinicId],
      validOwnerAuthId,
    );

    expect(sql).toContain(
      'ALTER TABLE "hero_dental_care_clinic_schema"."clinics" DISABLE TRIGGER trg_clinics_seed_default_rbac;',
    );
    expect(sql).toContain(
      'ALTER TABLE "hero_dental_care_clinic_schema"."clinics" ENABLE TRIGGER trg_clinics_seed_default_rbac;',
    );
    expect(sql).toContain('::TEXT::"hero_dental_care_clinic_schema"."ClinicStatus"');
    expect(sql).toContain('::TEXT::"hero_dental_care_clinic_schema"."InvoiceStatus"');
    expect(sql).toContain('INSERT INTO "hero_dental_care_clinic_schema"."tenant_configuration"');
    expect(sql).not.toContain("session_replication_role");
    expect(sql).not.toMatch(/\bDELETE\s+FROM\s+public\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).not.toContain('c."subscription_plan"');
    expect(sql).not.toContain('c."request_ref"');
    expect(sql).not.toContain('c."reviewed_by"');
    expect(sql).not.toContain('c."reviewed_at"');
    expect(sql).not.toContain('c."rejection_reason"');
  });

  it("covers all required operational and RBAC tables in dependency order", () => {
    const tables = TENANT_COPY_TABLE_PLAN.map((t) => t.table);
    expect(tables.indexOf("clinics")).toBeLessThan(tables.indexOf("branches"));
    expect(tables.indexOf("branches")).toBeLessThan(tables.indexOf("clinic_branches"));
    expect(tables.indexOf("clinics")).toBeLessThan(tables.indexOf("patients"));
    expect(tables.indexOf("patients")).toBeLessThan(tables.indexOf("appointments"));
    expect(tables.indexOf("invoices")).toBeLessThan(tables.indexOf("invoice_items"));
    expect(tables.indexOf("roles")).toBeLessThan(tables.indexOf("role_permissions"));
    expect(tables.indexOf("roles")).toBeLessThan(tables.indexOf("user_roles"));
  });
});
