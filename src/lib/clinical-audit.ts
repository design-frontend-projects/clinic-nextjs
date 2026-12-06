import { auditService } from "@/features/rbac/services/audit.service";
import { runWithTenantSchema } from "@/lib/db/tenant-context";

export interface ClinicalAuditParams {
  clinicId: string;
  schemaName?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
}

/**
 * Best-effort wrapper over `auditService.logChange` for clinical server actions.
 * Persists structured audit records in `audit_logs` while remaining safe in
 * unit tests that mock only clinical Prisma delegates.
 */
export async function logClinicalAudit(params: ClinicalAuditParams): Promise<void> {
  try {
    await runWithTenantSchema(params.schemaName, () =>
      auditService.logChange(params.clinicId, params.action, {
        actorId: params.actorId ?? null,
        actorEmail: params.actorEmail ?? null,
        entityType: params.entityType,
        entityId: params.entityId ?? null,
        oldValues: params.oldValues ?? null,
        newValues: params.newValues ?? null,
      }),
    );
  } catch (err) {
    if (process.env.NODE_ENV !== "test") {
      console.warn("[clinical-audit] Failed to write audit log:", err);
    }
  }
}
