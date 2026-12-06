import { describe, expect, it } from "vitest";
import {
  buildTenantDiagramScope,
  filterAllowedDiagramOptions,
  validateDiagramSelectionForTenant,
} from "../tenant-diagram-policy";

const DENTISTRY_SPEC = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Dentistry",
  name_ar: "الأسنان",
  diagram_key: "dentistry",
};

const CARDIOLOGY_SPEC = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Cardiology",
  name_ar: "القلب",
  diagram_key: "cardiology",
};

describe("tenant-diagram-policy", () => {
  it("prioritizes tenant_registrations.specialty_id over clinics.specialty_id", () => {
    const scope = buildTenantDiagramScope({
      registrationSpecialty: DENTISTRY_SPEC,
      clinicSpecialty: CARDIOLOGY_SPEC,
    });

    expect(scope.source).toBe("tenant_registration");
    expect(scope.allowedDiagramKey).toBe("dentistry");
    expect(scope.allowedDiagramKeys).toEqual(["dentistry"]);
    expect(scope.specialty?.id).toBe(DENTISTRY_SPEC.id);
  });

  it("falls back to clinics.specialty_id when registration specialty is null", () => {
    const scope = buildTenantDiagramScope({
      registrationSpecialty: null,
      clinicSpecialty: CARDIOLOGY_SPEC,
    });

    expect(scope.source).toBe("clinic");
    expect(scope.allowedDiagramKey).toBe("cardiology");
    expect(scope.allowedDiagramKeys).toEqual(["cardiology"]);
    expect(scope.specialty?.id).toBe(CARDIOLOGY_SPEC.id);
  });

  it("falls back to general_body only when both registration and clinic specialties are null", () => {
    const scope = buildTenantDiagramScope({
      registrationSpecialty: null,
      clinicSpecialty: null,
    });

    expect(scope.source).toBe("fallback_general_body");
    expect(scope.allowedDiagramKey).toBe("general_body");
    expect(scope.allowedDiagramKeys).toEqual(["general_body"]);
    expect(scope.specialty).toBeNull();
  });

  it("validates matching diagramKey and specialtyId, and rejects unauthorized selections", () => {
    const scope = buildTenantDiagramScope({
      registrationSpecialty: DENTISTRY_SPEC,
      clinicSpecialty: null,
    });

    expect(
      validateDiagramSelectionForTenant(
        {
          diagramKey: "dentistry",
          chartDataDiagramKey: "dentistry",
          specialtyId: DENTISTRY_SPEC.id,
        },
        scope,
      ),
    ).toEqual({ valid: true });

    expect(
      validateDiagramSelectionForTenant(
        {
          diagramKey: "cardiology",
          chartDataDiagramKey: "cardiology",
          specialtyId: DENTISTRY_SPEC.id,
        },
        scope,
      ),
    ).toEqual({
      valid: false,
      error:
        "Selected diagram is not allowed for this clinic's registered specialty",
    });

    expect(
      validateDiagramSelectionForTenant(
        {
          diagramKey: "dentistry",
          chartDataDiagramKey: "cardiology",
          specialtyId: DENTISTRY_SPEC.id,
        },
        scope,
      ),
    ).toEqual({
      valid: false,
      error: "Chart diagram key mismatch",
    });

    expect(
      validateDiagramSelectionForTenant(
        {
          diagramKey: "dentistry",
          chartDataDiagramKey: "dentistry",
          specialtyId: CARDIOLOGY_SPEC.id,
        },
        scope,
      ),
    ).toEqual({
      valid: false,
      error:
        "Selected specialty does not match this clinic's registered specialty",
    });
  });

  it("filters DIAGRAM_OPTIONS strictly to permitted diagram keys", () => {
    const filtered = filterAllowedDiagramOptions(["dentistry"]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.key).toBe("dentistry");
  });
});
