import { cache as reactCache } from "react";
import type { CoreUserStatus, PlatformAdminRole } from "@/generated/prisma-core";
import { prismaCore } from "@/lib/db/core-prisma";

export interface CorePlatformUserRecord {
  id: string;
  auth_user_id: string;
  email: string;
  full_name: string | null;
  is_platform_admin: boolean;
  platform_role: PlatformAdminRole | null;
  status: CoreUserStatus;
}

/**
 * Request-cached lookup of a `clinic_core.users` record by Supabase `auth_user_id`.
 * Shared across `getTenantInfo()`, `requireAppOwner()`, `isAppOwner()`, and
 * `/onboarding` so a render issues at most one query per request.
 */
export const loadCoreUserByAuthId = reactCache(
  async (authUserId: string): Promise<CorePlatformUserRecord | null> => {
    return prismaCore.users.findUnique({
      where: { auth_user_id: authUserId },
      select: {
        id: true,
        auth_user_id: true,
        email: true,
        full_name: true,
        is_platform_admin: true,
        platform_role: true,
        status: true,
      },
    });
  },
);
