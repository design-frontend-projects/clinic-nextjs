import { getLocale } from "next-intl/server";
import { redirect } from "@/i18n/routing";
import type { PlatformAdminRole } from "@/generated/prisma-core";
import { getSupabaseSession } from "@/lib/auth";
import { loadCoreUserByAuthId } from "@/lib/platform-admin";
import { prisma } from "@/lib/prisma";
import {
  extractActiveRbacRoleNames,
  isCorePlatformAdmin,
  resolveEffectiveProfileRole,
} from "@/lib/role-resolution";
import { roleHomePath } from "@/lib/role-routes";

async function loadProfileWithRoles(userId: string) {
  return prisma.profiles.findUnique({
    where: { auth_user_id: userId },
    select: {
      id: true,
      role: true,
      full_name: true,
      email: true,
      status: true,
      user_roles: {
        where: { is_active: true, deleted_at: null },
        select: {
          roles: {
            select: {
              name: true,
              is_active: true,
              deleted_at: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Validates that the current user is an active platform administrator via
 * `clinic_core.users` (`is_platform_admin = true`, non-null valid `platform_role`,
 * `status = 'active'`), falling back to legacy `public.profiles` (`app_owner`)
 * only when no `clinic_core.users` row exists for the user.
 * Redirects unauthenticated, blocked, or inactive users to `/sign-in`, and
 * non-platform-admin users to their role dashboard.
 */
export async function requireAppOwner() {
  const session = await getSupabaseSession();
  if (!session?.user?.id) {
    return redirect({ href: "/sign-in", locale: await getLocale() });
  }

  const coreUser = await loadCoreUserByAuthId(session.user.id);
  if (coreUser && isCorePlatformAdmin(coreUser)) {
    if (coreUser.status !== "active") {
      return redirect({ href: "/sign-in", locale: await getLocale() });
    }

    return {
      id: coreUser.id,
      role: "app_owner" as const,
      isPlatformAdmin: true as const,
      platformRole: coreUser.platform_role as PlatformAdminRole,
      full_name: coreUser.full_name,
      email: coreUser.email,
      status: coreUser.status,
    };
  }

  const profile = await loadProfileWithRoles(session.user.id);
  if (!profile || profile.status === "blocked") {
    return redirect({ href: "/sign-in", locale: await getLocale() });
  }

  const effectiveRole = resolveEffectiveProfileRole(
    profile.role,
    extractActiveRbacRoleNames(profile.user_roles),
    { allowLegacyAppOwner: coreUser === null },
  );

  if (effectiveRole !== "app_owner") {
    return redirect({
      href: effectiveRole ? roleHomePath(effectiveRole) : "/",
      locale: await getLocale(),
    });
  }

  if (profile.status !== "active") {
    return redirect({ href: "/sign-in", locale: await getLocale() });
  }

  return {
    id: profile.id,
    role: "app_owner" as const,
    isPlatformAdmin: true as const,
    platformRole: null as PlatformAdminRole | null,
    full_name: profile.full_name,
    email: profile.email,
    status: profile.status,
  };
}

/**
 * Returns true if the current user is an active platform administrator (via
 * `clinic_core.users`, or legacy `public.profiles` `app_owner` when no
 * `clinic_core.users` row exists), false otherwise.
 */
export async function isAppOwner() {
  const session = await getSupabaseSession();
  if (!session?.user?.id) return false;

  const coreUser = await loadCoreUserByAuthId(session.user.id);
  if (coreUser) {
    return isCorePlatformAdmin(coreUser) && coreUser.status === "active";
  }

  const profile = await loadProfileWithRoles(session.user.id);
  if (!profile || profile.status !== "active") return false;

  const effectiveRole = resolveEffectiveProfileRole(
    profile.role,
    extractActiveRbacRoleNames(profile.user_roles),
  );

  return effectiveRole === "app_owner";
}
