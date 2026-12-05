import { prismaCore } from "@/lib/db/core-prisma";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { TenantEmailConflictCode } from "@/types/tenant-request.types";

export type { TenantEmailConflictCode };

export type TenantEmailCheckResult =
  | { exists: false; cleanedOrphan: boolean }
  | {
      exists: true;
      conflictCode: TenantEmailConflictCode;
      message: string;
    };

/**
 * Returns status-aware user guidance without exposing private clinic names or
 * reference numbers to unauthenticated callers.
 */
export function getTenantEmailConflictMessage(
  code: TenantEmailConflictCode,
): string {
  switch (code) {
    case "pending_approval":
    case "provisioning":
      return "A clinic account request with this email is already pending review. Use Track Request Status to check its progress.";
    case "rejected":
      return "A previous clinic account request with this email was declined. Use Track Request Status for details or contact support.";
    case "suspended":
    case "archived":
      return "An account with this email already exists and is currently inactive. Please contact platform support.";
    case "platform_admin":
    case "active_account":
      return "An account with this email already exists. Please sign in instead.";
  }
}

function mapTenantStatusToConflictCode(
  tenantStatus: string | null | undefined,
): TenantEmailConflictCode {
  switch (tenantStatus) {
    case "pending_approval":
      return "pending_approval";
    case "provisioning":
      return "provisioning";
    case "rejected":
      return "rejected";
    case "suspended":
      return "suspended";
    case "archived":
      return "archived";
    default:
      return "active_account";
  }
}

function isSupabaseUserNotFoundError(
  error: { status?: number; code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  if (error.status === 404 || error.code === "user_not_found") return true;
  const msg = (error.message ?? "").toLowerCase();
  return msg.includes("not found") || msg.includes("does not exist");
}

/**
 * Check whether an applicant owner email already exists in `clinic_core.users`
 * or `clinic_core.tenant_registrations`.
 *
 * When a `clinic_core.users` record is a verified orphan (not a platform admin,
 * 0 owned tenants, 0 memberships, 0 registrations, and confirmed absent from
 * `auth.users`), it is treated as available:
 * - read-only checks (`cleanupOrphan = false`) perform no writes;
 * - submit checks (`cleanupOrphan = true`) delete the orphan row so signup can
 *   proceed cleanly without hitting `users_email_key`.
 */
export async function checkTenantOwnerEmailInCore(
  email: string,
  options?: { cleanupOrphan?: boolean },
): Promise<TenantEmailCheckResult> {
  const normalizedEmail = email.trim().toLowerCase();

  const [coreUser, registration] = await Promise.all([
    prismaCore.users.findFirst({
      where: { email: { equals: normalizedEmail, mode: "insensitive" } },
      select: {
        id: true,
        auth_user_id: true,
        is_platform_admin: true,
        status: true,
        owned_tenants: {
          select: { id: true, status: true, approval_status: true },
          orderBy: { created_at: "desc" },
          take: 1,
        },
        tenant_memberships: {
          select: { id: true, status: true },
          take: 1,
        },
      },
    }),
    prismaCore.tenant_registrations.findFirst({
      where: {
        applicant_email: { equals: normalizedEmail, mode: "insensitive" },
      },
      select: {
        id: true,
        tenant: { select: { status: true, approval_status: true } },
      },
      orderBy: { created_at: "desc" },
    }),
  ]);

  if (!coreUser && !registration) {
    return { exists: false, cleanedOrphan: false };
  }

  const isOrphanCandidate =
    Boolean(coreUser) &&
    !registration &&
    !coreUser!.is_platform_admin &&
    coreUser!.owned_tenants.length === 0 &&
    coreUser!.tenant_memberships.length === 0;

  if (isOrphanCandidate && coreUser) {
    try {
      const supabaseAdmin = createSupabaseServerClient();
      const { data, error } = await supabaseAdmin.auth.admin.getUserById(
        coreUser.auth_user_id,
      );

      if (!data?.user && isSupabaseUserNotFoundError(error)) {
        if (options?.cleanupOrphan) {
          await prismaCore.users.deleteMany({ where: { id: coreUser.id } });
          return { exists: false, cleanedOrphan: true };
        }
        return { exists: false, cleanedOrphan: false };
      }
    } catch (error) {
      // Transient Auth API failure: do not delete; fall through to safe block.
      console.error(
        "[tenant-existence] Failed to verify orphan auth_user_id:",
        error,
      );
    }
  }

  let conflictCode: TenantEmailConflictCode;
  if (coreUser?.is_platform_admin) {
    conflictCode = "platform_admin";
  } else {
    const tenantStatus =
      coreUser?.owned_tenants[0]?.status ?? registration?.tenant?.status ?? null;
    conflictCode = mapTenantStatusToConflictCode(tenantStatus);
  }

  return {
    exists: true,
    conflictCode,
    message: getTenantEmailConflictMessage(conflictCode),
  };
}
