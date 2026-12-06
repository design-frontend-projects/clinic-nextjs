import { describe, expect, it, vi } from "vitest";
import {
  fetchCoreTenantAccountSnapshot,
  resolveCoreTenant,
} from "@/lib/tenant-subscription-snapshot";

const AUTH_ID = "11111111-1111-4111-8111-111111111111";
const PROFILE_ID = "22222222-2222-4222-8222-222222222222";
const TENANT_ID = "33333333-3333-4333-8333-333333333333";
const PLAN_ID = "44444444-4444-4444-8444-444444444444";
const SUB_ID = "55555555-5555-4555-8555-555555555555";
const CORE_USER_ID = "66666666-6666-4666-8666-666666666666";

function makeCoreTenantRow(withSub = true) {
  return {
    id: TENANT_ID,
    owner_user_id: CORE_USER_ID,
    status: "active",
    owner: {
      id: CORE_USER_ID,
      auth_user_id: AUTH_ID,
      email: "owner@clinic.com",
      full_name: "Dr. Owner",
      phone: "+201001234567",
      status: "active",
      created_at: new Date("2026-06-01T10:00:00.000Z"),
    },
    subscription: withSub
      ? {
          id: SUB_ID,
          tenant_id: TENANT_ID,
          plan_id: PLAN_ID,
          plan: {
            id: PLAN_ID,
            name: "Pro",
            billing_period: "monthly",
            price: { toString: () => "99.5", valueOf: () => 99.5 },
            currency: "USD",
          },
          start_date: new Date("2026-06-01T00:00:00.000Z"),
          end_date: new Date("2026-07-01T00:00:00.000Z"),
          renewal_date: null,
          activated_at: new Date("2026-06-01T00:00:00.000Z"),
          grace_period_days: 7,
          status: "active",
          billing_cycle: "monthly",
          price: { valueOf: () => 99.5 },
          discount_amount: { valueOf: () => 10 },
          currency: "USD",
          payment_status: "succeeded",
          payment_reference: "TX-1",
          notes: null,
          created_at: new Date("2026-06-01T00:00:00.000Z"),
          updated_at: new Date("2026-06-01T00:00:00.000Z"),
        }
      : null,
  };
}

describe("tenant-subscription-snapshot (clinic_core)", () => {
  it("resolves clinic_core tenant by tenantId or owner auth_user_id and serializes Decimal/Date fields", async () => {
    const coreDb = {
      tenants: {
        findUnique: vi.fn().mockResolvedValueOnce(makeCoreTenantRow(true)),
        findFirst: vi.fn(),
      },
    };
    const publicDb = {
      profiles: {
        findUnique: vi.fn().mockResolvedValueOnce({
          id: PROFILE_ID,
          auth_user_id: AUTH_ID,
          tenant_id: TENANT_ID,
          clinic_id: TENANT_ID,
          branch_id: null,
          full_name: "Dr. Owner",
          email: "owner@clinic.com",
          phone: "+201001234567",
          specialty: null,
          role: "owner",
          is_owner: true,
          status: "active",
          is_profile_completed: true,
          created_at: new Date("2026-06-01T10:00:00.000Z"),
        }),
      },
    };

    const snapshot = await fetchCoreTenantAccountSnapshot(
      coreDb,
      publicDb,
      TENANT_ID,
    );

    expect(coreDb.tenants.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: TENANT_ID } }),
    );
    expect(publicDb.profiles.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { auth_user_id: AUTH_ID } }),
    );
    expect(snapshot.profile).toEqual({
      id: PROFILE_ID,
      auth_user_id: AUTH_ID,
      tenant_id: TENANT_ID,
      clinic_id: TENANT_ID,
      branch_id: null,
      full_name: "Dr. Owner",
      email: "owner@clinic.com",
      phone: "+201001234567",
      specialty: null,
      role: "owner",
      is_owner: true,
      status: "active",
      is_profile_completed: true,
      created_at: "2026-06-01T10:00:00.000Z",
    });
    expect(snapshot.subscription).toEqual({
      id: SUB_ID,
      tenant_id: TENANT_ID,
      plan_id: PLAN_ID,
      plan: {
        id: PLAN_ID,
        name: "Pro",
        billing_period: "monthly",
        price: 99.5,
        currency: "USD",
      },
      start_date: "2026-06-01T00:00:00.000Z",
      end_date: "2026-07-01T00:00:00.000Z",
      renewal_date: null,
      activated_at: "2026-06-01T00:00:00.000Z",
      grace_period_days: 7,
      status: "active",
      billing_cycle: "monthly",
      price: 99.5,
      discount: 10,
      currency: "USD",
      payment_status: "succeeded",
      payment_reference: "TX-1",
      notes: null,
      created_at: "2026-06-01T00:00:00.000Z",
      updated_at: "2026-06-01T00:00:00.000Z",
    });
  });

  it("falls back to clinic_core.users profile synthesis when no public.profiles row exists yet", async () => {
    const coreDb = {
      tenants: {
        findUnique: vi.fn().mockResolvedValueOnce(null),
        findFirst: vi.fn().mockResolvedValueOnce(makeCoreTenantRow(false)),
      },
    };
    const publicDb = {
      profiles: {
        findUnique: vi.fn().mockResolvedValueOnce(null),
      },
    };

    const snapshot = await fetchCoreTenantAccountSnapshot(
      coreDb,
      publicDb,
      AUTH_ID,
    );

    expect(snapshot.subscription).toBeNull();
    expect(snapshot.profile).toMatchObject({
      id: CORE_USER_ID,
      auth_user_id: AUTH_ID,
      tenant_id: TENANT_ID,
      email: "owner@clinic.com",
      role: "owner",
      is_owner: true,
    });
  });

  it("throws if the tenant does not exist in clinic_core", async () => {
    const coreDb = {
      tenants: {
        findUnique: vi.fn().mockResolvedValueOnce(null),
        findFirst: vi.fn().mockResolvedValueOnce(null),
      },
    };

    await expect(
      fetchCoreTenantAccountSnapshot(coreDb, null, TENANT_ID),
    ).rejects.toThrow(/Tenant not found in clinic_core/);
  });

  it("resolves tenantId and ownerAuthUserId from either tenant.id or owner auth_user_id", async () => {
    const coreDb = {
      tenants: {
        findUnique: vi.fn().mockResolvedValueOnce(makeCoreTenantRow(false)),
        findFirst: vi.fn(),
      },
    };

    const resolved = await resolveCoreTenant(coreDb, TENANT_ID);
    expect(resolved).toMatchObject({
      tenantId: TENANT_ID,
      ownerUserId: CORE_USER_ID,
      ownerAuthUserId: AUTH_ID,
    });
    expect(coreDb.tenants.findFirst).not.toHaveBeenCalled();
  });
});
