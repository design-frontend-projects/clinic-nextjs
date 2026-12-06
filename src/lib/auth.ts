import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { cache as reactCache } from "react";
import { isBranchLockedRole, isMultiBranchRole } from "@/types/clinic.types";
import { getSupabaseEnv } from "@/lib/supabase/env";
import type { ClinicStatus } from "@prisma/client";
import type { PlatformAdminRole } from "@/generated/prisma-core";
import { prismaCore } from "@/lib/db/core-prisma";
import { getTenantDb, type TenantDbClient } from "@/lib/db/tenant-context";
import { loadCoreUserByAuthId } from "@/lib/platform-admin";
import { planToLegacyTier } from "@/lib/subscription-provisioning";
import {
  evaluateTenantAccess,
  type TenantAccessDenied,
  type TenantAccessResult,
} from "@/lib/tenant-access";
import {
  extractActiveRbacRoleNames,
  isCorePlatformAdmin,
  resolveEffectiveProfileRole,
} from "@/lib/role-resolution";
import { resolveDiagramKeyForSpecialty } from "@/lib/body-chart/registry";
import {
  DEFAULT_TENANT_CURRENCY,
  type TenantCurrencyInfo,
} from "@/lib/currency";

export interface TenantInfo {
  userId: string;
  orgId: null;
  profileId: string;
  role: string;
  isPlatformAdmin?: boolean;
  platformRole?: PlatformAdminRole | null;
  fullName: string | null;
  email: string | null;
  profileStatus: string;
  is_profile_completed: boolean;
  is_owner: boolean;
  clinicId: string | null;
  clinicName: string | null;
  clinicStatus: ClinicStatus | null;
  clinicSpecialtyId?: string | null;
  registrationSpecialtyId?: string | null;
  clinicSpecialtyName?: string | null;
  clinicSpecialtyNameAr?: string | null;
  clinicDiagramKey?: string | null;
  countryId?: string | null;
  defaultCurrencyId?: string | null;
  currency?: TenantCurrencyInfo | null;
  subscriptionPlan: string;
  branchId: string | null;
  branchName: string | null;
  branchLocked: boolean;
  auth_user_id: string;
  schemaName?: string | null;
  coreTenantId?: string | null;
  isLegacyPublicTenant?: boolean;
  access: TenantAccessResult;
}

/**
 * Helper to fetch the current authenticated user from cookies (server-side).
 *
 * Uses `supabase.auth.getUser()`, which authenticates the token by contacting the
 * Supabase Auth server, instead of `getSession()` — the latter returns whatever is
 * in the cookie store without verifying it and is unsafe to trust on the server.
 *
 * Wrapped in React `cache()` so the `getUser()` round-trip to the Supabase Auth
 * server runs at most once per request.
 */
export const getSupabaseSession = reactCache(async () => {
  const cookieStore = await cookies();
  const { url, anonKey } = getSupabaseEnv();
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // The `set` method was called from a Server Component.
        }
      },
    },
  });

  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return null;
  }
  return { user: data.user };
});

interface CoreTenantWithMeta {
  id: string;
  tenant_name: string;
  schema_name: string | null;
  status: string;
  provisioning_status: string;
  activated_at: Date | null;
  country_id?: string | null;
  default_currency_id?: string | null;
  default_currency?: TenantCurrencyInfo | null;
  registration: {
    request_ref: string;
    clinic_name: string;
    schema_name: string | null;
    rejection_reason: string | null;
    specialty_id: string | null;
  } | null;
  subscription: {
    status: string;
    payment_status: string;
    start_date: Date;
    end_date: Date | null;
    activated_at: Date | null;
    billing_cycle: string;
    price: unknown;
    grace_period_days: number;
    plan: {
      name: string;
      price: unknown;
    } | null;
  } | null;
}

const CORE_TENANT_INCLUDE = {
  default_currency: {
    select: {
      id: true,
      code: true,
      name: true,
      name_ar: true,
      symbol: true,
      symbol_ar: true,
      symbol_position: true,
      decimal_digits: true,
      thousands_separator: true,
      decimal_separator: true,
    },
  },
  registration: {
    select: {
      request_ref: true,
      clinic_name: true,
      schema_name: true,
      rejection_reason: true,
      specialty_id: true,
    },
  },
  subscription: {
    select: {
      status: true,
      payment_status: true,
      start_date: true,
      end_date: true,
      activated_at: true,
      billing_cycle: true,
      price: true,
      grace_period_days: true,
      plan: {
        select: {
          name: true,
          price: true,
        },
      },
    },
  },
} as const;

function resolveCoreTenantCurrency(
  coreTenant: CoreTenantWithMeta | null,
): TenantCurrencyInfo {
  const cur = coreTenant?.default_currency;
  if (!cur) return DEFAULT_TENANT_CURRENCY;
  return {
    id: cur.id,
    code: cur.code,
    name: cur.name,
    name_ar: cur.name_ar,
    symbol: cur.symbol,
    symbol_ar: cur.symbol_ar ?? null,
    symbol_position: cur.symbol_position,
    decimal_digits: Number(cur.decimal_digits ?? 2),
    thousands_separator: cur.thousands_separator ?? ",",
    decimal_separator: cur.decimal_separator ?? ".",
  };
}

async function resolveCoreSpecialtyMeta(
  specialtyId: string | null | undefined,
): Promise<{
  id: string;
  name: string;
  name_ar: string | null;
  diagram_key: string;
} | null> {
  if (!specialtyId || !prismaCore.specialties?.findUnique) {
    return null;
  }
  try {
    return await prismaCore.specialties.findUnique({
      where: { id: specialtyId },
      select: {
        id: true,
        name: true,
        name_ar: true,
        diagram_key: true,
      },
    });
  } catch {
    return null;
  }
}

/**
 * Retrieve tenant information for the currently logged-in user.
 *
 * Resolves the user's `clinic_core` membership / tenant + `schema_name` (from
 * `tenant_registrations.schema_name` / `tenants.schema_name`) FIRST, enforces
 * central platform gates, and then queries operational profile/clinic/branch
 * data strictly from `getTenantPrisma(schemaName)` (falling back to legacy
 * `public` `prisma` only for pre-existing active tenants whose `schema_name`
 * is still `NULL`).
 */
export const getTenantInfo = reactCache(async (): Promise<TenantInfo | null> => {
  const session = await getSupabaseSession();
  if (!session?.user?.id) return null;
  const userId = session.user.id;

  const coreUser = await loadCoreUserByAuthId(userId);
  if (coreUser && isCorePlatformAdmin(coreUser)) {
    const access = evaluateTenantAccess({
      role: "app_owner",
      profileStatus: coreUser.status,
      clinic: null,
      subscription: null,
    });

    return {
      userId,
      orgId: null,
      profileId: coreUser.id,
      role: "app_owner",
      isPlatformAdmin: true,
      platformRole: coreUser.platform_role,
      fullName: coreUser.full_name,
      email: coreUser.email,
      profileStatus: coreUser.status,
      is_profile_completed: true,
      is_owner: false,
      clinicId: null,
      clinicName: null,
      clinicStatus: null,
      clinicSpecialtyId: null,
      registrationSpecialtyId: null,
      clinicSpecialtyName: null,
      clinicSpecialtyNameAr: null,
      clinicDiagramKey: null,
      countryId: null,
      defaultCurrencyId: null,
      currency: null,
      subscriptionPlan: "free",
      branchId: null,
      branchName: null,
      branchLocked: false,
      auth_user_id: userId,
      schemaName: null,
      coreTenantId: null,
      isLegacyPublicTenant: false,
      access,
    };
  }

  let coreTenant: CoreTenantWithMeta | null = null;
  let coreMembershipRole: string | null = null;
  let coreMembershipStatus: string | null = null;
  let coreUserRecord: {
    id: string;
    email: string;
    full_name: string | null;
    status: string;
  } | null = null;

  try {
    if (prismaCore.users?.findUnique) {
      const userWithTenants = await prismaCore.users.findUnique({
        where: { auth_user_id: userId },
        select: {
          id: true,
          email: true,
          full_name: true,
          status: true,
          tenant_memberships: {
            include: {
              tenant: { include: CORE_TENANT_INCLUDE },
            },
            orderBy: [{ is_primary_owner: "desc" }, { created_at: "asc" }],
          },
          owned_tenants: {
            include: CORE_TENANT_INCLUDE,
            orderBy: { created_at: "asc" },
          },
        },
      });

      if (userWithTenants) {
        coreUserRecord = {
          id: userWithTenants.id,
          email: userWithTenants.email,
          full_name: userWithTenants.full_name,
          status: userWithTenants.status,
        };

        const memberships = userWithTenants.tenant_memberships ?? [];
        const ownedTenants = userWithTenants.owned_tenants ?? [];

        const activeMembership =
          memberships.find(
            (m) => m.status === "active" && m.tenant.status === "active",
          ) ??
          memberships.find((m) => m.status === "active") ??
          memberships[0];

        if (activeMembership) {
          coreTenant = activeMembership.tenant as unknown as CoreTenantWithMeta;
          coreMembershipRole = activeMembership.role;
          coreMembershipStatus = activeMembership.status;
        } else if (ownedTenants.length > 0) {
          const activeOwned =
            ownedTenants.find((t) => t.status === "active") ??
            ownedTenants[0];
          coreTenant = activeOwned as unknown as CoreTenantWithMeta;
          coreMembershipRole = "owner";
          coreMembershipStatus = userWithTenants.status;
        }
      }
    }
  } catch (err) {
    console.warn("[auth] Failed to resolve clinic_core tenant context:", err);
  }

  const loadedSchemaName = coreTenant
    ? (coreTenant.registration?.schema_name ?? coreTenant.schema_name ?? null)
    : null;

  const isLegacyPublicTenant = !loadedSchemaName;

  if (coreTenant) {
    const coreSub = coreTenant.subscription;
    const precheckAccess = evaluateTenantAccess({
      role: coreMembershipRole ?? "owner",
      profileStatus:
        coreMembershipStatus === "blocked"
          ? "blocked"
          : coreUserRecord?.status ?? "active",
      clinic: {
        status: coreTenant.status,
        request_ref: coreTenant.registration?.request_ref ?? null,
        rejection_reason: coreTenant.registration?.rejection_reason ?? null,
        activated_at: coreTenant.activated_at,
      },
      subscription: coreSub
        ? {
            status: String(coreSub.status),
            payment_status: String(coreSub.payment_status),
            start_date: coreSub.start_date,
            end_date: coreSub.end_date,
            activated_at: coreSub.activated_at,
            billing_cycle: String(coreSub.billing_cycle),
            price: Number(coreSub.price),
            grace_period_days: coreSub.grace_period_days,
          }
        : null,
    });

    if (!precheckAccess.allowed) {
      return {
        userId,
        orgId: null,
        profileId: coreUserRecord?.id ?? userId,
        role: coreMembershipRole ?? "owner",
        isPlatformAdmin: false,
        platformRole: null,
        fullName: coreUserRecord?.full_name ?? null,
        email: coreUserRecord?.email ?? null,
        profileStatus: coreUserRecord?.status ?? "inactive",
        is_profile_completed: false,
        is_owner: coreMembershipRole === "owner",
        clinicId: coreTenant.id,
        clinicName:
          coreTenant.registration?.clinic_name || coreTenant.tenant_name,
        clinicStatus: null,
        clinicSpecialtyId: null,
        registrationSpecialtyId: null,
        clinicSpecialtyName: null,
        clinicSpecialtyNameAr: null,
        clinicDiagramKey: null,
        countryId: coreTenant.country_id ?? null,
        defaultCurrencyId: coreTenant.default_currency_id ?? null,
        currency: resolveCoreTenantCurrency(coreTenant),
        subscriptionPlan: coreSub?.plan
          ? planToLegacyTier(coreSub.plan)
          : "free",
        branchId: null,
        branchName: null,
        branchLocked: false,
        auth_user_id: userId,
        schemaName: loadedSchemaName,
        coreTenantId: coreTenant.id,
        isLegacyPublicTenant: false,
        access: precheckAccess,
      };
    }

    const canFallbackToLegacyPublic =
      !loadedSchemaName &&
      coreTenant.status === "active" &&
      coreTenant.provisioning_status === "not_started";

    if (!loadedSchemaName && !canFallbackToLegacyPublic) {
      return {
        userId,
        orgId: null,
        profileId: coreUserRecord?.id ?? userId,
        role: coreMembershipRole ?? "owner",
        isPlatformAdmin: false,
        platformRole: null,
        fullName: coreUserRecord?.full_name ?? null,
        email: coreUserRecord?.email ?? null,
        profileStatus: coreUserRecord?.status ?? "active",
        is_profile_completed: false,
        is_owner: coreMembershipRole === "owner",
        clinicId: coreTenant.id,
        clinicName:
          coreTenant.registration?.clinic_name || coreTenant.tenant_name,
        clinicStatus: null,
        clinicSpecialtyId: null,
        registrationSpecialtyId: null,
        clinicSpecialtyName: null,
        clinicSpecialtyNameAr: null,
        clinicDiagramKey: null,
        countryId: coreTenant.country_id ?? null,
        defaultCurrencyId: coreTenant.default_currency_id ?? null,
        currency: resolveCoreTenantCurrency(coreTenant),
        subscriptionPlan: coreSub?.plan
          ? planToLegacyTier(coreSub.plan)
          : "free",
        branchId: null,
        branchName: null,
        branchLocked: false,
        auth_user_id: userId,
        schemaName: null,
        coreTenantId: coreTenant.id,
        isLegacyPublicTenant: false,
        access: {
          allowed: false,
          code: "provisioning",
          requestRef: coreTenant.registration?.request_ref ?? null,
        },
      };
    }
  }

  const db = getTenantDb(loadedSchemaName);

  const profile = await db.profiles.findFirst({
    where: { auth_user_id: userId },
    select: {
      id: true,
      role: true,
      full_name: true,
      email: true,
      is_profile_completed: true,
      tenant_id: true,
      is_owner: true,
      status: true,
      branch_id: true,
      user_roles: {
        where: { is_active: true, deleted_at: null },
        select: {
          tenant_id: true,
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
  if (!profile) return null;

  const effectiveRole = resolveEffectiveProfileRole(
    profile.role,
    extractActiveRbacRoleNames(profile.user_roles),
    { allowLegacyAppOwner: coreUser === null },
  );
  const isPlatformAppOwner = effectiveRole === "app_owner";

  let tenantId = isPlatformAppOwner ? null : profile.tenant_id;

  if (!isPlatformAppOwner && !tenantId && !profile.is_owner) {
    let recoveredTenantId =
      profile.user_roles?.find((ur) => ur.tenant_id)?.tenant_id ?? null;
    if (!recoveredTenantId && profile.user_roles === undefined) {
      const userRole = await db.user_roles.findFirst({
        where: { profile_id: profile.id, is_active: true, deleted_at: null },
        select: { tenant_id: true },
      });
      recoveredTenantId = userRole?.tenant_id ?? null;
    }
    if (recoveredTenantId) {
      tenantId = recoveredTenantId;
      try {
        await db.profiles.update({
          where: { id: profile.id },
          data: { tenant_id: tenantId, clinic_id: tenantId },
        });
      } catch {
        // Non-fatal repair failure
      }
    }
  }

  let doctorHasAssignments = false;
  let doctorActiveBranchId: string | null = null;
  if (!isPlatformAppOwner && isMultiBranchRole(effectiveRole)) {
    const assignments = await db.profile_branches.findMany({
      where: { profile_id: profile.id },
      select: { clinic_id: true, branch_id: true, is_primary: true },
    });
    if (assignments.length > 0) {
      doctorHasAssignments = true;
      const assignedClinicIds = Array.from(
        new Set(assignments.map((a) => a.clinic_id)),
      );
      const cookieStore = await cookies();

      let activeClinicId = cookieStore.get("active_clinic_id")?.value ?? null;
      if (!activeClinicId || !assignedClinicIds.includes(activeClinicId)) {
        activeClinicId =
          tenantId && assignedClinicIds.includes(tenantId)
            ? tenantId
            : assignedClinicIds[0];
      }
      tenantId = activeClinicId;

      const clinicAssignments = assignments.filter(
        (a) => a.clinic_id === activeClinicId,
      );
      let activeBranchId = cookieStore.get("active_branch_id")?.value ?? null;
      if (
        !activeBranchId ||
        !clinicAssignments.some((a) => a.branch_id === activeBranchId)
      ) {
        const primary =
          clinicAssignments.find((a) => a.is_primary) ?? clinicAssignments[0];
        activeBranchId = primary?.branch_id ?? null;
      }
      doctorActiveBranchId = activeBranchId;
    }
  }

  const clinicSelect = {
    id: true,
    name: true,
    auth_user_id: true,
    status: true,
    activated_at: true,
    specialty_id: true,
  } as const;

  const baseClinicSelect = {
    id: true,
    name: true,
    auth_user_id: true,
    status: true,
  } as const;

  const queryFullClinic = () =>
    tenantId
      ? db.clinics.findUnique({
          where: { id: tenantId },
          select: clinicSelect,
        })
      : db.clinics.findFirst({
          where: { auth_user_id: userId, AND: { is_primary: true } },
          select: clinicSelect,
        });

  type ClinicQueryResult = {
    id: string;
    name: string;
    auth_user_id: string | null;
    status: ClinicStatus;
    activated_at: Date | null;
    specialty_id: string | null;
  } | null;

  let clinic: ClinicQueryResult = null;
  if (!isPlatformAppOwner) {
    try {
      clinic = await queryFullClinic();
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code !== "P2022") {
        throw err;
      }
      const row = tenantId
        ? await db.clinics.findUnique({
            where: { id: tenantId },
            select: baseClinicSelect,
          })
        : await db.clinics.findFirst({
            where: { auth_user_id: userId, AND: { is_primary: true } },
            select: baseClinicSelect,
          });
      clinic = row
        ? {
            ...row,
            activated_at: null,
            specialty_id: null,
          }
        : null;
    }
  }

  // If no coreTenant was found via user memberships/ownership, attempt lookup
  // by legacy clinic.id / clinic.auth_user_id.
  if (!isPlatformAppOwner && !coreTenant) {
    const subscriptionOwnerAuthId =
      clinic?.auth_user_id ?? (profile.is_owner ? userId : null);
    try {
      if (clinic?.id && prismaCore.tenants?.findUnique) {
        coreTenant = (await prismaCore.tenants.findUnique({
          where: { id: clinic.id },
          include: CORE_TENANT_INCLUDE,
        })) as unknown as CoreTenantWithMeta | null;
      }
      if (!coreTenant && subscriptionOwnerAuthId && prismaCore.tenants?.findFirst) {
        coreTenant = (await prismaCore.tenants.findFirst({
          where: { owner: { auth_user_id: subscriptionOwnerAuthId } },
          orderBy: { created_at: "asc" },
          include: CORE_TENANT_INCLUDE,
        })) as unknown as CoreTenantWithMeta | null;
      }
    } catch (err) {
      console.warn(
        "[auth] Failed to load clinic_core tenant/subscription state:",
        err,
      );
      coreTenant = null;
    }
  }

  const registrationSpecialtyId = isPlatformAppOwner
    ? null
    : (coreTenant?.registration?.specialty_id ?? null);

  const registrationSpecialty =
    !isPlatformAppOwner && registrationSpecialtyId
      ? await resolveCoreSpecialtyMeta(registrationSpecialtyId)
      : null;

  const clinicSpecialty = isPlatformAppOwner
    ? null
    : (registrationSpecialty ??
      (clinic?.specialty_id && clinic.specialty_id !== registrationSpecialtyId
        ? await resolveCoreSpecialtyMeta(clinic.specialty_id)
        : null));

  const ownerSubscription = coreTenant?.subscription ?? null;
  const resolvedSubscriptionPlan = ownerSubscription?.plan
    ? planToLegacyTier(ownerSubscription.plan)
    : "free";

  const branchLocked =
    !isPlatformAppOwner &&
    !doctorHasAssignments &&
    !(profile.is_owner ?? false) &&
    isBranchLockedRole(effectiveRole);

  let branchId: string | null = null;
  let branchName: string | null = null;

  if (!isPlatformAppOwner) {
    if (doctorHasAssignments) {
      branchId = doctorActiveBranchId;
    } else if (branchLocked) {
      branchId = profile.branch_id ?? null;
    } else {
      const cookieStore = await cookies();
      branchId = cookieStore.get("active_branch_id")?.value ?? null;
    }

    if (branchId && clinic?.id) {
      const link = await db.clinic_branches.findFirst({
        where: { branch_id: branchId, clinic_id: clinic.id },
        select: { branches: { select: { name: true } } },
      });
      if (link) {
        branchName = link.branches.name;
      } else {
        branchId = null;
      }
    } else if (branchId && !clinic?.id) {
      branchId = null;
    }
  }

  const accessClinicInput = clinic
    ? {
        status:
          coreTenant?.status === "pending_approval" ||
          coreTenant?.status === "provisioning" ||
          coreTenant?.status === "rejected" ||
          coreTenant?.status === "suspended" ||
          coreTenant?.status === "archived"
            ? String(coreTenant.status)
            : clinic.status,
        request_ref: coreTenant?.registration?.request_ref ?? null,
        rejection_reason: coreTenant?.registration?.rejection_reason ?? null,
        activated_at: clinic.activated_at ?? coreTenant?.activated_at ?? null,
      }
    : coreTenant &&
        (coreTenant.status === "pending_approval" ||
          coreTenant.status === "provisioning" ||
          coreTenant.status === "rejected" ||
          coreTenant.status === "suspended" ||
          coreTenant.status === "archived")
      ? {
          status: String(coreTenant.status),
          request_ref: coreTenant.registration?.request_ref ?? null,
          rejection_reason: coreTenant.registration?.rejection_reason ?? null,
          activated_at: coreTenant.activated_at ?? null,
        }
      : null;

  const access = evaluateTenantAccess({
    role: effectiveRole,
    profileStatus: profile.status,
    clinic: accessClinicInput,
    subscription: ownerSubscription
      ? {
          status: String(ownerSubscription.status),
          payment_status: String(ownerSubscription.payment_status),
          start_date: ownerSubscription.start_date,
          end_date: ownerSubscription.end_date,
          activated_at: ownerSubscription.activated_at,
          billing_cycle: String(ownerSubscription.billing_cycle),
          price: Number(ownerSubscription.price),
          grace_period_days: ownerSubscription.grace_period_days,
        }
      : null,
  });

  const finalSchemaName =
    loadedSchemaName ??
    coreTenant?.registration?.schema_name ??
    coreTenant?.schema_name ??
    null;

  return {
    userId,
    orgId: null,
    profileId: profile.id,
    role: effectiveRole,
    isPlatformAdmin: isPlatformAppOwner,
    platformRole: null,
    fullName: profile.full_name,
    email: profile.email,
    profileStatus: profile.status as string,
    is_profile_completed: profile.is_profile_completed ?? false,
    is_owner: profile.is_owner ?? false,
    clinicId: isPlatformAppOwner ? null : (clinic?.id ?? null),
    clinicName: isPlatformAppOwner ? null : (clinic?.name ?? null),
    clinicStatus: isPlatformAppOwner ? null : (clinic?.status ?? null),
    clinicSpecialtyId: isPlatformAppOwner
      ? null
      : (clinicSpecialty?.id ?? registrationSpecialtyId ?? clinic?.specialty_id ?? null),
    registrationSpecialtyId,
    clinicSpecialtyName: isPlatformAppOwner
      ? null
      : (clinicSpecialty?.name ?? null),
    clinicSpecialtyNameAr: isPlatformAppOwner
      ? null
      : (clinicSpecialty?.name_ar ?? null),
    clinicDiagramKey: isPlatformAppOwner
      ? null
      : (clinicSpecialty ? resolveDiagramKeyForSpecialty(clinicSpecialty) : null),
    countryId: isPlatformAppOwner ? null : (coreTenant?.country_id ?? null),
    defaultCurrencyId: isPlatformAppOwner
      ? null
      : (coreTenant?.default_currency_id ?? null),
    currency: isPlatformAppOwner ? null : resolveCoreTenantCurrency(coreTenant),
    subscriptionPlan: isPlatformAppOwner ? "free" : resolvedSubscriptionPlan,
    branchId,
    branchName,
    branchLocked,
    auth_user_id: userId,
    schemaName: isPlatformAppOwner ? null : finalSchemaName,
    coreTenantId: isPlatformAppOwner ? null : (coreTenant?.id ?? null),
    isLegacyPublicTenant: isPlatformAppOwner
      ? false
      : finalSchemaName
        ? false
        : isLegacyPublicTenant,
    access,
  };
});

/**
 * Ensure the user is authenticated and has a valid, non-blocked profile.
 */
export async function requireAuthenticatedTenant() {
  const tenant = await getTenantInfo();
  if (!tenant || tenant.profileStatus === "blocked") {
    throw new Error("Unauthorized: No tenant info found");
  }
  return tenant;
}

/**
 * Ensure the user also has an associated clinic and active/paid/non-expired
 * tenant access.
 */
export async function requireTenantInfo() {
  const tenant = await getTenantInfo();
  if (!tenant) {
    throw new Error("Unauthorized: No tenant info found");
  }
  if (!tenant.clinicId) {
    throw new Error(
      "Configuration Error: The logged‑in user's profile does not have an assigned clinic_id. Please ensure your profile is linked to a clinic.",
    );
  }
  if (!tenant.access.allowed) {
    throw new Error(`Forbidden: Tenant access denied (${tenant.access.code})`);
  }
  return {
    ...tenant,
    clinicId: tenant.clinicId,
  };
}

/**
 * Resolve the authenticated tenant context together with its isolated Prisma 7
 * client (`getTenantPrisma(tenant.schemaName)` or safe legacy `public` fallback).
 */
export async function requireTenantDb(): Promise<{
  tenant: TenantInfo & { clinicId: string };
  db: TenantDbClient;
}> {
  const tenant = await requireTenantInfo();
  if (!tenant.schemaName && tenant.isLegacyPublicTenant === false) {
    throw new Error("Forbidden: Tenant schema is not provisioned yet.");
  }
  return {
    tenant,
    db: getTenantDb(tenant.schemaName),
  };
}

/**
 * Resolve tenant context for a dashboard layout without throwing.
 */
export async function resolveDashboardTenant(): Promise<
  | { status: "unauthenticated" }
  | { status: "blocked"; access: TenantAccessDenied }
  | { status: "app-owner" }
  | { status: "no-clinic" }
  | { status: "ok"; tenant: TenantInfo & { clinicId: string } }
> {
  const tenant = await getTenantInfo();
  if (!tenant) return { status: "unauthenticated" };
  if (!tenant.access.allowed) {
    return { status: "blocked", access: tenant.access };
  }
  if (tenant.role === "app_owner") return { status: "app-owner" };
  if (!tenant.clinicId) return { status: "no-clinic" };
  return { status: "ok", tenant: { ...tenant, clinicId: tenant.clinicId } };
}
