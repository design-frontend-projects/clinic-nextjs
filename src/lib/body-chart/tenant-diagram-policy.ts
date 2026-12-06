import type { DiagramKey, SpecialtyOption } from "@/types/body-chart.types";
import {
  DIAGRAM_OPTIONS,
  resolveDiagramKeyForSpecialty,
} from "@/lib/body-chart/registry";

export interface RawSpecialtyRecord {
  id: string;
  name: string;
  name_ar: string | null;
  diagram_key?: string | null;
}

export type TenantDiagramScopeSource =
  | "tenant_registration"
  | "clinic"
  | "fallback_general_body";

export interface TenantDiagramScope {
  readonly allowedDiagramKey: DiagramKey;
  readonly allowedDiagramKeys: readonly DiagramKey[];
  readonly specialty: SpecialtyOption | null;
  readonly source: TenantDiagramScopeSource;
}

function toSpecialtyOption(record: RawSpecialtyRecord): SpecialtyOption {
  return {
    id: record.id,
    name: record.name,
    name_ar: record.name_ar,
    diagram_key: resolveDiagramKeyForSpecialty(record),
  };
}

/**
 * Resolve the single permitted body-chart diagram scope for a tenant.
 *
 * Precedence:
 * 1. `clinic_core.tenant_registrations.specialty_id`
 * 2. Tenant `clinics.specialty_id`
 * 3. `general_body` fallback
 */
export function buildTenantDiagramScope(params: {
  registrationSpecialty?: RawSpecialtyRecord | null;
  clinicSpecialty?: RawSpecialtyRecord | null;
}): TenantDiagramScope {
  if (params.registrationSpecialty) {
    const option = toSpecialtyOption(params.registrationSpecialty);
    return {
      allowedDiagramKey: option.diagram_key,
      allowedDiagramKeys: [option.diagram_key],
      specialty: option,
      source: "tenant_registration",
    };
  }

  if (params.clinicSpecialty) {
    const option = toSpecialtyOption(params.clinicSpecialty);
    return {
      allowedDiagramKey: option.diagram_key,
      allowedDiagramKeys: [option.diagram_key],
      specialty: option,
      source: "clinic",
    };
  }

  return {
    allowedDiagramKey: "general_body",
    allowedDiagramKeys: ["general_body"],
    specialty: null,
    source: "fallback_general_body",
  };
}

/**
 * Validate a save request's diagram selection and optional specialty ID against
 * the tenant's resolved diagram scope.
 */
export function validateDiagramSelectionForTenant(
  input: {
    diagramKey: DiagramKey;
    chartDataDiagramKey?: DiagramKey;
    specialtyId?: string | null;
  },
  scope: TenantDiagramScope,
): { valid: true } | { valid: false; error: string } {
  if (!scope.allowedDiagramKeys.includes(input.diagramKey)) {
    return {
      valid: false,
      error: "Selected diagram is not allowed for this clinic's registered specialty",
    };
  }

  if (
    input.chartDataDiagramKey &&
    input.chartDataDiagramKey !== input.diagramKey
  ) {
    return {
      valid: false,
      error: "Chart diagram key mismatch",
    };
  }

  if (
    input.specialtyId &&
    input.specialtyId !== (scope.specialty?.id ?? null)
  ) {
    return {
      valid: false,
      error: "Selected specialty does not match this clinic's registered specialty",
    };
  }

  return { valid: true };
}

/**
 * Filter diagram dropdown options strictly to the tenant's permitted keys.
 */
export function filterAllowedDiagramOptions(
  allowedDiagramKeys: readonly DiagramKey[],
): typeof DIAGRAM_OPTIONS {
  const allowed = new Set<DiagramKey>(allowedDiagramKeys);
  return DIAGRAM_OPTIONS.filter((opt) => allowed.has(opt.key));
}
