import { describe, expect, it } from "vitest";
import {
  assertValidTenantSchemaName,
  buildCandidateSchemaName,
  InvalidTenantSchemaError,
  isValidTenantSchemaName,
  MAX_PG_IDENT_BYTES,
  normalizeTenantBaseSlug,
  quotePgIdent,
} from "@/lib/db/schema-guard";

describe("schema-guard", () => {
  describe("isValidTenantSchemaName / assertValidTenantSchemaName", () => {
    it("accepts valid tenant schema names up to 63 bytes", () => {
      expect(isValidTenantSchemaName("bluecare_clinic_schema")).toBe(true);
      expect(isValidTenantSchemaName("medplus_clinic_schema")).toBe(true);
      expect(isValidTenantSchemaName("healthcenter01_clinic_schema")).toBe(true);
      expect(isValidTenantSchemaName("a_clinic_schema")).toBe(true);

      const exact63 = `${"a".repeat(49)}_clinic_schema`;
      expect(Buffer.byteLength(exact63, "utf8")).toBe(MAX_PG_IDENT_BYTES);
      expect(assertValidTenantSchemaName(exact63)).toBe(exact63);
    });

    it("rejects missing suffix, uppercase, punctuation, leading digits, and >63 bytes", () => {
      const invalidNames: unknown[] = [
        "",
        null,
        undefined,
        123,
        "bluecare",
        "BlueCare_clinic_schema",
        "blue-care_clinic_schema",
        "blue care_clinic_schema",
        "01clinic_clinic_schema",
        "_clinic_schema",
        `${"a".repeat(50)}_clinic_schema`, // 64 bytes
        "bluecare_clinic_schema; DROP SCHEMA public;",
        "../bluecare_clinic_schema",
      ];

      for (const candidate of invalidNames) {
        expect(isValidTenantSchemaName(candidate)).toBe(false);
        expect(() => assertValidTenantSchemaName(candidate)).toThrow(
          InvalidTenantSchemaError,
        );
      }
    });

    it("rejects reserved system schema names and prefixes", () => {
      const reserved = [
        "public",
        "clinic_core",
        "auth",
        "storage",
        "realtime",
        "public_clinic_schema",
        "clinic_core_clinic_schema",
        "auth_clinic_schema",
        "pg_catalog_clinic_schema",
        "pg_temp_1_clinic_schema",
        "supabase_admin_clinic_schema",
      ];

      for (const candidate of reserved) {
        expect(isValidTenantSchemaName(candidate)).toBe(false);
        expect(() => assertValidTenantSchemaName(candidate)).toThrow(
          InvalidTenantSchemaError,
        );
      }
    });
  });

  describe("normalizeTenantBaseSlug & buildCandidateSchemaName", () => {
    it("normalizes mixed case, spaces, punctuation, and diacritics", () => {
      expect(normalizeTenantBaseSlug("BlueCare Health Clinic!")).toBe(
        "bluecare_health_clinic",
      );
      expect(normalizeTenantBaseSlug("Café Médical -- Branch #1")).toBe(
        "cafe_medical_branch_1",
      );
      expect(normalizeTenantBaseSlug("123 MedPlus")).toBe("t_123_medplus");
      expect(normalizeTenantBaseSlug("___")).toBe("clinic");
      expect(normalizeTenantBaseSlug("public")).toBe("t_public");
      expect(normalizeTenantBaseSlug("pg_shadow")).toBe("t_pg_shadow");
    });

    it("strips duplicate _clinic_schema suffix before building candidate", () => {
      expect(buildCandidateSchemaName("bluecare_clinic_schema")).toBe(
        "bluecare_clinic_schema",
      );
      expect(buildCandidateSchemaName("BlueCare Clinic", 2)).toBe(
        "bluecare_clinic_2_clinic_schema",
      );
    });

    it("keeps long names and collision suffixes within 63 bytes", () => {
      const veryLong = "very_long_international_specialty_medical_center_organization_name";
      const first = buildCandidateSchemaName(veryLong);
      const collided = buildCandidateSchemaName(veryLong, 42);

      expect(Buffer.byteLength(first, "utf8")).toBeLessThanOrEqual(
        MAX_PG_IDENT_BYTES,
      );
      expect(Buffer.byteLength(collided, "utf8")).toBeLessThanOrEqual(
        MAX_PG_IDENT_BYTES,
      );
      expect(first.endsWith("_clinic_schema")).toBe(true);
      expect(collided.endsWith("_42_clinic_schema")).toBe(true);
      expect(isValidTenantSchemaName(first)).toBe(true);
      expect(isValidTenantSchemaName(collided)).toBe(true);
    });
  });

  describe("quotePgIdent", () => {
    it("quotes valid identifiers and rejects unsafe SQL strings", () => {
      expect(quotePgIdent("bluecare_clinic_schema")).toBe(
        '"bluecare_clinic_schema"',
      );
      expect(() => quotePgIdent('blue"care')).toThrow(InvalidTenantSchemaError);
      expect(() => quotePgIdent("blue care")).toThrow(InvalidTenantSchemaError);
      expect(() => quotePgIdent("a".repeat(64))).toThrow(
        InvalidTenantSchemaError,
      );
    });
  });
});
