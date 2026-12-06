// src/lib/rbac.ts
import { evaluationService } from "@/features/rbac/services/evaluation.service";
import { getTenantInfo } from "@/lib/auth";
import { runWithTenantSchema } from "@/lib/db/tenant-context";

/**
 * Profile roles that bypass tenant permission checks. `owner`/`admin` are the
 * tenant super-users (they share full management permissions per product spec);
 * `app_owner` is the platform operator. This is the single source of truth for
 * the bypass identity — `lib/permissions.ts` and `lib/subscription.ts` delegate
 * here so all entry points agree (previously each used a different string).
 */
const BYPASS_PROFILE_ROLES = new Set(["owner", "admin", "app_owner"]);

/**
 * Clinical practitioner actions that a Clinic Admin must NEVER automatically
 * receive via unconditional role bypass — they require explicit RBAC assignment.
 */
export const PRACTITIONER_ONLY_PERMISSIONS = new Set([
  "encounters.sign",
  "encounters.close",
  "encounters.amend",
]);

export function isBypassRole(role?: string | null): boolean {
  return !!role && BYPASS_PROFILE_ROLES.has(role);
}

export async function hasPermission(permissionName: string): Promise<boolean> {
  const tenant = await getTenantInfo();
  if (!tenant || tenant.profileStatus === "blocked") return false;
  if (tenant.role === "app_owner") return true;
  if (!tenant.clinicId) return false;

  const isAdminRestrictedClinical =
    tenant.role === "admin" && PRACTITIONER_ONLY_PERMISSIONS.has(permissionName);

  if (!isAdminRestrictedClinical && isBypassRole(tenant.role)) return true;

  const result = await runWithTenantSchema(tenant.schemaName, () =>
    evaluationService.evaluatePermission(
      tenant.clinicId!,
      tenant.profileId,
      permissionName,
    ),
  );
  return result.allowed;
}

export async function getUserPermissions(): Promise<string[]> {
  const tenant = await getTenantInfo();
  if (!tenant || !tenant.clinicId) return [];
  return runWithTenantSchema(tenant.schemaName, () =>
    evaluationService.getUserActivePermissions(
      tenant.clinicId!,
      tenant.profileId,
    ),
  );
}

export async function getUserRoles(): Promise<string[]> {
  const tenant = await getTenantInfo();
  if (!tenant || !tenant.clinicId) return [];
  const { rbacService } = await import("@/features/rbac/services/rbac.service");
  const roles = await runWithTenantSchema(tenant.schemaName, () =>
    rbacService.getUserRoles(tenant.clinicId!, tenant.profileId),
  );
  return (roles as Array<{ roles: { name: string } }>).map((ur) => ur.roles.name);
}
