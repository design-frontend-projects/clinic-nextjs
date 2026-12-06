import { AsyncLocalStorage } from "async_hooks";
import type { PrismaClient } from "@prisma/client";
import { prisma, prismaBase } from "@/lib/prisma";
import { prismaCore } from "@/lib/db/core-prisma";
import { assertValidTenantSchemaName } from "@/lib/db/schema-guard";
import {
  getTenantPrisma,
  getTenantPrismaBase,
} from "@/lib/db/tenant-prisma";

/**
 * Operational Prisma client type shared across isolated tenant schemas
 * (`getTenantPrisma(schemaName)`) and legacy `public` fallback (`prisma`).
 */
export type TenantDbClient = PrismaClient;

export const tenantSchemaStorage = new AsyncLocalStorage<string | null>();

/**
 * Execute an async callback with `schemaName` bound to `AsyncLocalStorage` so
 * repository classes (such as `RBACRepository`) automatically target the
 * active tenant schema without changing their public method signatures.
 */
export function runWithTenantSchema<T>(
  schemaName: string | null | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const resolved = schemaName ? assertValidTenantSchemaName(schemaName) : null;
  return tenantSchemaStorage.run(resolved, fn);
}

/**
 * Resolve the operational Prisma client for `schemaName` (isolated
 * `{tenant}_clinic_schema`), or fall back to legacy `public` `prisma` when
 * `schemaName` is null/undefined.
 */
export function getTenantDb(
  schemaName: string | null | undefined,
): TenantDbClient {
  if (schemaName) {
    return getTenantPrisma(schemaName) as unknown as TenantDbClient;
  }
  return prisma;
}

/**
 * Resolve the un-extended operational Prisma client (tombstones visible) for
 * RxDB sync PULL/PUSH handlers.
 */
export function getTenantDbBase(
  schemaName: string | null | undefined,
): TenantDbClient {
  if (schemaName) {
    return getTenantPrismaBase(schemaName) as unknown as TenantDbClient;
  }
  return prismaBase;
}

/**
 * Return the operational Prisma client for the current `tenantSchemaStorage`
 * context (or legacy `public` `prisma` outside a store).
 */
export function getCurrentTenantDb(): TenantDbClient {
  return getTenantDb(tenantSchemaStorage.getStore());
}

export type CoreMembershipRole =
  | "owner"
  | "admin"
  | "doctor"
  | "staff"
  | "receptionist"
  | "pharmacist"
  | "patient";

export type CoreMembershipStatus = "invited" | "active" | "inactive" | "blocked";

/**
 * Keep `clinic_core.users` and `clinic_core.tenant_memberships` synchronized
 * whenever a tenant clinic creates or links an internal staff/doctor/patient
 * Supabase Auth account so subsequent sign-ins resolve `schema_name` cleanly.
 */
export async function syncCoreTenantMembership(params: {
  authUserId: string;
  email: string;
  fullName?: string | null;
  phone?: string | null;
  coreTenantId: string | null | undefined;
  tenantProfileId?: string | null;
  role: CoreMembershipRole;
  status?: CoreMembershipStatus;
  isPrimaryOwner?: boolean;
}): Promise<void> {
  if (!params.coreTenantId) return;

  const normalizedEmail = params.email.trim().toLowerCase();
  const coreUser = await prismaCore.users.upsert({
    where: { auth_user_id: params.authUserId },
    update: {
      email: normalizedEmail,
      full_name: params.fullName ?? undefined,
      phone: params.phone ?? undefined,
    },
    create: {
      auth_user_id: params.authUserId,
      email: normalizedEmail,
      full_name: params.fullName ?? null,
      phone: params.phone ?? null,
      status: "active",
    },
    select: { id: true },
  });

  await prismaCore.tenant_memberships.upsert({
    where: {
      user_id_tenant_id: {
        user_id: coreUser.id,
        tenant_id: params.coreTenantId,
      },
    },
    update: {
      tenant_profile_id: params.tenantProfileId ?? undefined,
      role: params.role,
      status: params.status ?? "active",
      ...(params.isPrimaryOwner !== undefined
        ? { is_primary_owner: params.isPrimaryOwner }
        : {}),
    },
    create: {
      user_id: coreUser.id,
      tenant_id: params.coreTenantId,
      tenant_profile_id: params.tenantProfileId ?? null,
      role: params.role,
      is_primary_owner: params.isPrimaryOwner ?? false,
      status: params.status ?? "active",
    },
  });
}
