import type {
  TenantAccountSnapshot,
  TenantOwnerProfileRecord,
  TenantSubscriptionPlanSummary,
  TenantSubscriptionRecord,
} from "@/types/subscription.types";

export const TENANT_OWNER_PROFILE_SELECT = {
  id: true,
  auth_user_id: true,
  tenant_id: true,
  clinic_id: true,
  branch_id: true,
  full_name: true,
  email: true,
  phone: true,
  specialty: true,
  role: true,
  is_owner: true,
  status: true,
  is_profile_completed: true,
  created_at: true,
} as const;

export const TENANT_SUBSCRIPTION_INCLUDE = {
  plan: {
    select: {
      id: true,
      name: true,
      billing_period: true,
      price: true,
      currency: true,
    },
  },
} as const;

interface RawProfileRow {
  id: string;
  auth_user_id: string;
  tenant_id: string | null;
  clinic_id: string | null;
  branch_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  specialty: string | null;
  role: string | null;
  is_owner: boolean;
  status: string;
  is_profile_completed: boolean | null;
  created_at: Date | string;
}

interface RawPlanRow {
  id: string;
  name: string;
  billing_period: string;
  price: unknown;
  currency: string;
}

interface RawSubscriptionRow {
  id: string;
  tenant_id: string;
  plan_id: string;
  plan?: RawPlanRow | null;
  start_date: Date | string;
  end_date: Date | string | null;
  renewal_date: Date | string | null;
  activated_at: Date | string | null;
  grace_period_days: number;
  status: string;
  billing_cycle: string;
  price: unknown;
  discount?: unknown;
  discount_amount?: unknown;
  currency: string;
  payment_status: string;
  payment_reference: string | null;
  notes: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface CoreUserSummaryRow {
  id: string;
  auth_user_id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  status: string;
  created_at: Date | string;
}

export interface CoreTenantSnapshotRow {
  id: string;
  owner_user_id: string;
  status: string;
  owner: CoreUserSummaryRow;
  subscription: RawSubscriptionRow | null;
}

export interface CoreTenantDbClient {
  tenants: {
    findUnique: (args: {
      where: { id: string };
      include: {
        owner: {
          select: {
            id: true;
            auth_user_id: true;
            email: true;
            full_name: true;
            phone: true;
            status: true;
            created_at: true;
          };
        };
        subscription: { include: typeof TENANT_SUBSCRIPTION_INCLUDE };
      };
    }) => Promise<CoreTenantSnapshotRow | null>;
    findFirst: (args: {
      where: { owner: { auth_user_id: string } };
      orderBy: { created_at: "asc" };
      include: {
        owner: {
          select: {
            id: true;
            auth_user_id: true;
            email: true;
            full_name: true;
            phone: true;
            status: true;
            created_at: true;
          };
        };
        subscription: { include: typeof TENANT_SUBSCRIPTION_INCLUDE };
      };
    }) => Promise<CoreTenantSnapshotRow | null>;
  };
}

export interface PublicProfileLookupClient {
  profiles: {
    findUnique: (args: {
      where: { auth_user_id: string };
      select: typeof TENANT_OWNER_PROFILE_SELECT;
    }) => Promise<RawProfileRow | null>;
  };
}

export interface ResolvedCoreTenant {
  tenantId: string;
  ownerUserId: string;
  ownerAuthUserId: string;
  tenant: CoreTenantSnapshotRow;
}

const CORE_TENANT_SNAPSHOT_INCLUDE = {
  owner: {
    select: {
      id: true,
      auth_user_id: true,
      email: true,
      full_name: true,
      phone: true,
      status: true,
      created_at: true,
    },
  },
  subscription: {
    include: TENANT_SUBSCRIPTION_INCLUDE,
  },
} as const;

function toIsoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function toNullableIsoString(
  value: Date | string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  return toIsoString(value);
}

function serializePlanSummary(
  plan: RawPlanRow | null | undefined,
): TenantSubscriptionPlanSummary | null {
  if (!plan) return null;
  return {
    id: plan.id,
    name: plan.name,
    billing_period: String(plan.billing_period),
    price: Number(plan.price),
    currency: plan.currency,
  };
}

/**
 * Convert a Prisma `profiles` row into a JSON-serializable object safe to
 * return from Next.js Server Actions.
 */
export function serializeTenantProfile(
  row: RawProfileRow,
): TenantOwnerProfileRecord {
  return {
    id: row.id,
    auth_user_id: row.auth_user_id,
    tenant_id: row.tenant_id ?? null,
    clinic_id: row.clinic_id ?? null,
    branch_id: row.branch_id ?? null,
    full_name: row.full_name ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    specialty: row.specialty ?? null,
    role: row.role ? String(row.role) : null,
    is_owner: Boolean(row.is_owner),
    status: String(row.status),
    is_profile_completed: Boolean(row.is_profile_completed),
    created_at: toIsoString(row.created_at),
  };
}

/**
 * Convert a `clinic_core.tenant_subscriptions` row (converting `Decimal` and
 * `Date` values, supporting both `discount_amount` and `discount`) into a
 * JSON-serializable object safe to return from Server Actions.
 */
export function serializeTenantSubscription(
  row: RawSubscriptionRow,
): TenantSubscriptionRecord {
  const rawDiscount = row.discount_amount ?? row.discount;
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    plan_id: row.plan_id,
    plan: serializePlanSummary(row.plan),
    start_date: toIsoString(row.start_date),
    end_date: toNullableIsoString(row.end_date),
    renewal_date: toNullableIsoString(row.renewal_date),
    activated_at: toNullableIsoString(row.activated_at),
    grace_period_days: Number(row.grace_period_days ?? 7),
    status: String(row.status),
    billing_cycle: String(row.billing_cycle),
    price: Number(row.price),
    discount:
      rawDiscount === null || rawDiscount === undefined
        ? null
        : Number(rawDiscount),
    currency: row.currency,
    payment_status: String(row.payment_status),
    payment_reference: row.payment_reference ?? null,
    notes: row.notes ?? null,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  };
}

/**
 * Resolve a `clinic_core.tenants` record from either `clinic_core.tenants.id`
 * (= `public.clinics.id`) or the owner's `auth_user_id`.
 */
export async function resolveCoreTenant(
  coreDb: CoreTenantDbClient,
  tenantOrOwnerAuthId: string,
): Promise<ResolvedCoreTenant | null> {
  const byTenantId = await coreDb.tenants.findUnique({
    where: { id: tenantOrOwnerAuthId },
    include: CORE_TENANT_SNAPSHOT_INCLUDE,
  });
  if (byTenantId) {
    return {
      tenantId: byTenantId.id,
      ownerUserId: byTenantId.owner_user_id,
      ownerAuthUserId: byTenantId.owner.auth_user_id,
      tenant: byTenantId,
    };
  }

  const byOwnerAuthId = await coreDb.tenants.findFirst({
    where: { owner: { auth_user_id: tenantOrOwnerAuthId } },
    orderBy: { created_at: "asc" },
    include: CORE_TENANT_SNAPSHOT_INCLUDE,
  });
  if (!byOwnerAuthId) return null;

  return {
    tenantId: byOwnerAuthId.id,
    ownerUserId: byOwnerAuthId.owner_user_id,
    ownerAuthUserId: byOwnerAuthId.owner.auth_user_id,
    tenant: byOwnerAuthId,
  };
}

/**
 * Fetch and serialize a tenant's central `clinic_core` subscription and owner
 * profile (enriching from `public.profiles` when provisioned, otherwise
 * synthesizing from `clinic_core.users`).
 */
export async function fetchCoreTenantAccountSnapshot(
  coreDb: CoreTenantDbClient,
  publicDb: PublicProfileLookupClient | null,
  tenantOrOwnerAuthId: string,
): Promise<TenantAccountSnapshot> {
  const resolved = await resolveCoreTenant(coreDb, tenantOrOwnerAuthId);
  if (!resolved) {
    throw new Error(
      `Tenant not found in clinic_core for identifier ${tenantOrOwnerAuthId}`,
    );
  }

  const { tenant, ownerAuthUserId } = resolved;
  const profileRow = publicDb
    ? await publicDb.profiles.findUnique({
        where: { auth_user_id: ownerAuthUserId },
        select: TENANT_OWNER_PROFILE_SELECT,
      })
    : null;

  const profile: TenantOwnerProfileRecord = profileRow
    ? serializeTenantProfile(profileRow)
    : {
        id: tenant.owner.id,
        auth_user_id: tenant.owner.auth_user_id,
        tenant_id: tenant.id,
        clinic_id: tenant.id,
        branch_id: null,
        full_name: tenant.owner.full_name ?? null,
        email: tenant.owner.email ?? null,
        phone: tenant.owner.phone ?? null,
        specialty: null,
        role: "owner",
        is_owner: true,
        status: String(tenant.owner.status),
        is_profile_completed: tenant.status === "active",
        created_at: toIsoString(tenant.owner.created_at),
      };

  return {
    subscription: tenant.subscription
      ? serializeTenantSubscription(tenant.subscription)
      : null,
    profile,
  };
}
