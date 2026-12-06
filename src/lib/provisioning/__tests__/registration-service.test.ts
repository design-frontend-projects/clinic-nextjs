import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockPlanFindFirst,
  mockSpecialtyFindFirst,
  mockCountryFindFirst,
  mockCurrencyFindFirst,
  mockTransaction,
} = vi.hoisted(() => ({
  mockPlanFindFirst: vi.fn(),
  mockSpecialtyFindFirst: vi.fn(),
  mockCountryFindFirst: vi.fn(),
  mockCurrencyFindFirst: vi.fn(),
  mockTransaction: vi.fn(),
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    subscription_plans: {
      findFirst: (...args: unknown[]) => mockPlanFindFirst(...args),
    },
    specialties: {
      findFirst: (...args: unknown[]) => mockSpecialtyFindFirst(...args),
    },
    countries: {
      findFirst: (...args: unknown[]) => mockCountryFindFirst(...args),
    },
    currencies: {
      findFirst: (...args: unknown[]) => mockCurrencyFindFirst(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

import {
  approveTenantRegistration,
  createDirectTenantInCore,
  rejectTenantRegistration,
  submitTenantRegistration,
} from "@/lib/provisioning/registration-service";

const AUTH_USER_ID = "11111111-1111-4111-8111-111111111111";
const CORE_USER_ID = "22222222-2222-4222-8222-222222222222";
const PLAN_ID = "33333333-3333-4333-8333-333333333333";
const TENANT_ID = "44444444-4444-4444-8444-444444444444";
const REG_ID = "55555555-5555-4555-8555-555555555555";
const SUB_ID = "66666666-6666-4666-8666-666666666666";
const JOB_ID = "77777777-7777-4777-8777-777777777777";
const ADMIN_ID = "88888888-8888-4888-8888-888888888888";
const COUNTRY_ID = "99999999-9999-4999-8999-999999999999";
const CURRENCY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("registration-service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("submitTenantRegistration creates pending_approval tenant with null schema_name, pending_approval subscription, and notifies admins", async () => {
    mockPlanFindFirst.mockResolvedValueOnce({
      id: PLAN_ID,
      name: "Pro Plan",
      billing_period: "monthly",
      price: 99,
      currency: "USD",
      default_grace_days: 7,
    });
    mockCountryFindFirst.mockResolvedValueOnce({ id: COUNTRY_ID });
    mockCurrencyFindFirst.mockResolvedValueOnce({ id: CURRENCY_ID });

    const now = new Date("2026-06-01T00:00:00Z");
    const tx = {
      users: {
        upsert: vi.fn().mockResolvedValue({
          id: CORE_USER_ID,
          auth_user_id: AUTH_USER_ID,
          email: "owner@bluecare.com",
          full_name: "Dr. Sarah",
          phone: null,
          created_at: now,
        }),
        findMany: vi.fn().mockResolvedValue([{ id: ADMIN_ID }]),
      },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ code: "TNT-0005" }])
        .mockResolvedValueOnce([{ nextval: BigInt(10) }]),
      tenants: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: TENANT_ID,
          tenant_code: "TNT-0005",
          slug: "bluecare",
        }),
      },
      tenant_registrations: { create: vi.fn() },
      tenant_memberships: { create: vi.fn() },
      tenant_subscriptions: {
        create: vi.fn().mockResolvedValue({
          id: SUB_ID,
          tenant_id: TENANT_ID,
          plan_id: PLAN_ID,
          status: "pending_approval",
          billing_cycle: "monthly",
          start_date: now,
          end_date: null,
          renewal_date: null,
          activated_at: null,
          grace_period_days: 7,
          price: 99,
          discount_amount: null,
          currency: "USD",
          payment_status: "pending",
          payment_reference: null,
          notes: null,
          created_at: now,
          updated_at: now,
        }),
      },
      tenant_subscription_history: { create: vi.fn() },
      tenant_onboarding_history: { create: vi.fn() },
      platform_audit_logs: { create: vi.fn() },
      platform_notifications: { createMany: vi.fn() },
    };

    mockTransaction.mockImplementationOnce(async (cb: (client: typeof tx) => unknown) =>
      cb(tx),
    );

    const res = await submitTenantRegistration({
      authUserId: AUTH_USER_ID,
      ownerEmail: "Owner@BlueCare.com",
      ownerName: "Dr. Sarah",
      clinicName: "BlueCare Clinic",
      countryId: COUNTRY_ID,
      currencyId: CURRENCY_ID,
      requestedPlanId: PLAN_ID,
    });

    expect(res).toMatchObject({
      tenantId: TENANT_ID,
      tenantCode: "TNT-0005",
      slug: "bluecare",
      status: "pending_approval",
      subscription: {
        id: SUB_ID,
        tenant_id: TENANT_ID,
        plan_id: PLAN_ID,
        status: "pending_approval",
        payment_status: "pending",
        plan: { id: PLAN_ID, name: "Pro Plan", price: 99, currency: "USD" },
      },
      profile: {
        id: CORE_USER_ID,
        auth_user_id: AUTH_USER_ID,
        tenant_id: TENANT_ID,
        email: "owner@bluecare.com",
        role: "owner",
        is_owner: true,
      },
    });
    expect(res.requestRef).toMatch(/^REQ-\d{4}-0010$/);

    expect(tx.tenants.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          schema_name: null,
          status: "pending_approval",
          approval_status: "pending",
          provisioning_status: "not_started",
          country_id: COUNTRY_ID,
          default_currency_id: CURRENCY_ID,
        }),
      }),
    );
    expect(tx.tenants.create.mock.calls[0][0].data).not.toHaveProperty("country");
    expect(tx.tenant_registrations.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenant_id: TENANT_ID,
          country_id: COUNTRY_ID,
          default_currency_id: CURRENCY_ID,
        }),
      }),
    );
    expect(tx.tenant_registrations.create.mock.calls[0][0].data).not.toHaveProperty("country");
    expect(tx.tenant_memberships.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "invited", role: "owner" }),
      }),
    );
    expect(tx.tenant_subscriptions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenant_id: TENANT_ID,
          plan_id: PLAN_ID,
          status: "pending_approval",
          payment_status: "pending",
        }),
      }),
    );
    expect(tx.tenant_subscription_history.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenant_subscription_id: SUB_ID,
          action: "REQUESTED",
        }),
      }),
    );
    expect(tx.platform_notifications.createMany).toHaveBeenCalledTimes(1);
  });

  it("submitTenantRegistration rejects inactive or missing country/currency", async () => {
    mockPlanFindFirst.mockResolvedValueOnce({
      id: PLAN_ID,
      name: "Pro Plan",
      billing_period: "monthly",
      price: 99,
      currency: "USD",
      default_grace_days: 7,
    });
    mockCountryFindFirst.mockResolvedValueOnce(null);
    mockCurrencyFindFirst.mockResolvedValueOnce({ id: CURRENCY_ID });

    await expect(
      submitTenantRegistration({
        authUserId: AUTH_USER_ID,
        ownerEmail: "owner@bluecare.com",
        ownerName: "Dr. Sarah",
        clinicName: "BlueCare Clinic",
        countryId: COUNTRY_ID,
        currencyId: CURRENCY_ID,
        requestedPlanId: PLAN_ID,
      }),
    ).rejects.toThrow("Selected country is not available.");
  });

  it("approveTenantRegistration locks schema name, upserts subscription, and queues initial_provision job", async () => {
    const tx = {
      tenants: {
        findUnique: vi.fn().mockResolvedValue({
          id: TENANT_ID,
          tenant_code: "TNT-0005",
          slug: "bluecare",
          schema_name: null,
          status: "pending_approval",
          approval_status: "pending",
          approved_at: null,
          registration: { id: REG_ID, requested_plan_id: PLAN_ID },
        }),
        update: vi.fn(),
      },
      subscription_plans: {
        findFirst: vi.fn().mockResolvedValue({
          id: PLAN_ID,
          plan_code: "pro_monthly",
          name: "Pro",
          billing_period: "monthly",
          trial_days: 14,
          default_grace_days: 7,
          price: 99,
          currency: "USD",
        }),
      },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ schema_name: "bluecare_clinic_schema" }]),
      tenant_registrations: { update: vi.fn() },
      tenant_subscriptions: {
        upsert: vi.fn().mockResolvedValue({ id: SUB_ID }),
      },
      tenant_subscription_history: { create: vi.fn() },
      provisioning_jobs: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: JOB_ID }),
      },
      tenant_onboarding_history: { create: vi.fn() },
      platform_audit_logs: { create: vi.fn() },
    };

    mockTransaction.mockImplementationOnce(async (cb: (client: typeof tx) => unknown) =>
      cb(tx),
    );

    const res = await approveTenantRegistration({
      tenantId: TENANT_ID,
      actorUserId: ADMIN_ID,
      actorEmail: "admin@platform.com",
    });

    expect(res).toEqual({
      tenantId: TENANT_ID,
      tenantCode: "TNT-0005",
      schemaName: "bluecare_clinic_schema",
      subscriptionId: SUB_ID,
      jobId: JOB_ID,
      deduplicatedJob: false,
    });
      expect(tx.tenants.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          schema_name: "bluecare_clinic_schema",
          status: "provisioning",
          approval_status: "approved",
          provisioning_status: "queued",
        }),
      }),
    );
    expect(tx.tenant_registrations.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          schema_name: "bluecare_clinic_schema",
        }),
      }),
    );
    expect(tx.provisioning_jobs.create).toHaveBeenCalledTimes(1);
  });

  it("createDirectTenantInCore persists schema_name on tenants + tenant_registrations and queues provisioning job", async () => {
    mockPlanFindFirst.mockResolvedValueOnce({
      id: PLAN_ID,
      name: "Pro Plan",
      billing_period: "monthly",
      price: 99,
      currency: "USD",
      default_grace_days: 7,
    });
    mockCountryFindFirst.mockResolvedValueOnce({ id: COUNTRY_ID });
    mockCurrencyFindFirst.mockResolvedValueOnce({ id: CURRENCY_ID });

    const tx = {
      users: {
        upsert: vi.fn().mockResolvedValue({ id: CORE_USER_ID }),
      },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ code: "TNT-0011" }])
        .mockResolvedValueOnce([{ nextval: BigInt(22) }])
        .mockResolvedValueOnce([{ schema_name: "al_noor_a1b2c3d4_clinic_schema" }]),
      tenants: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({
          id: TENANT_ID,
          tenant_code: "TNT-0011",
        }),
      },
      tenant_registrations: { create: vi.fn() },
      tenant_memberships: { create: vi.fn() },
      tenant_subscriptions: {
        create: vi.fn().mockResolvedValue({ id: SUB_ID }),
      },
      billing_payments: { create: vi.fn() },
      tenant_subscription_history: { create: vi.fn() },
      provisioning_jobs: {
        create: vi.fn().mockResolvedValue({ id: JOB_ID }),
      },
      tenant_onboarding_history: { create: vi.fn() },
      platform_audit_logs: { create: vi.fn() },
    };

    mockTransaction.mockImplementationOnce(async (cb: (client: typeof tx) => unknown) =>
      cb(tx),
    );

    const res = await createDirectTenantInCore({
      authUserId: AUTH_USER_ID,
      ownerName: "Dr. Sara Ali",
      ownerEmail: "sara@alnoor.com",
      ownerPhone: "+201001234567",
      clinicName: "Al Noor Clinic",
      countryId: COUNTRY_ID,
      currencyId: CURRENCY_ID,
      planId: PLAN_ID,
      branchName: "Main Branch",
      specialtyIds: [],
      actorUserId: ADMIN_ID,
      actorEmail: "admin@platform.com",
    });

    expect(res).toEqual({
      tenantId: TENANT_ID,
      tenantCode: "TNT-0011",
      schemaName: "al_noor_a1b2c3d4_clinic_schema",
      coreUserId: CORE_USER_ID,
      requestRef: expect.stringMatching(/^REQ-\d{4}-0022$/),
      subscriptionId: SUB_ID,
      jobId: JOB_ID,
    });
    expect(tx.tenants.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          schema_name: "al_noor_a1b2c3d4_clinic_schema",
          status: "provisioning",
          approval_status: "approved",
          country_id: COUNTRY_ID,
          default_currency_id: CURRENCY_ID,
        }),
      }),
    );
    expect(tx.tenant_registrations.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenant_id: TENANT_ID,
          schema_name: "al_noor_a1b2c3d4_clinic_schema",
          country_id: COUNTRY_ID,
          default_currency_id: CURRENCY_ID,
        }),
      }),
    );
    expect(tx.billing_payments.create).toHaveBeenCalledTimes(1);
    expect(tx.provisioning_jobs.create).toHaveBeenCalledTimes(1);
  });

  it("rejectTenantRegistration transitions status to rejected and audits reason", async () => {
    const tx = {
      tenants: {
        findUnique: vi.fn().mockResolvedValue({
          id: TENANT_ID,
          tenant_name: "BlueCare Clinic",
          owner_user_id: CORE_USER_ID,
          status: "pending_approval",
          approval_status: "pending",
          registration: { id: REG_ID },
        }),
        update: vi.fn(),
      },
      tenant_registrations: { update: vi.fn() },
      tenant_subscriptions: { updateMany: vi.fn() },
      tenant_onboarding_history: { create: vi.fn() },
      platform_audit_logs: { create: vi.fn() },
      platform_notifications: { create: vi.fn() },
    };

    mockTransaction.mockImplementationOnce(async (cb: (client: typeof tx) => unknown) =>
      cb(tx),
    );

    const res = await rejectTenantRegistration({
      tenantId: TENANT_ID,
      actorUserId: ADMIN_ID,
      reason: "Invalid medical license documentation",
    });

    expect(res).toEqual({ tenantId: TENANT_ID, status: "rejected" });
    expect(tx.tenants.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "rejected",
          approval_status: "rejected",
          subscription_status: "cancelled",
        }),
      }),
    );
    expect(tx.tenant_subscriptions.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenant_id: TENANT_ID },
        data: expect.objectContaining({ status: "cancelled" }),
      }),
    );
    expect(tx.platform_audit_logs.create).toHaveBeenCalledTimes(1);
  });
});
