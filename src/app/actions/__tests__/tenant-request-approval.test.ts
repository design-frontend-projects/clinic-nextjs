import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockRequireAppOwner,
  mockCreateUserAccount,
  mockCreateUserWithPassword,
  mockRollbackAuthUser,
  mockSendSetPasswordLink,
  mockRevalidatePath,
  mockCheckTenantOwnerEmailInCore,
  mockSubmitTenantRegistration,
  mockApproveTenantRegistration,
  mockRejectTenantRegistration,
  mockCreateDirectTenantInCore,
  mockProcessProvisioningJobById,
  mockRetryFailedProvisioning,
  mockEvictTenantPrisma,
  mockCoreTx,
  mockPrismaCore,
  mockTx,
  mockPrisma,
} = vi.hoisted(() => {
  const coreTx = {
    $queryRaw: vi.fn(),
    users: { upsert: vi.fn() },
    tenants: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    tenant_registrations: { update: vi.fn() },
    tenant_memberships: { create: vi.fn(), upsert: vi.fn() },
    tenant_subscriptions: {
      create: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    tenant_subscription_history: { create: vi.fn() },
    billing_payments: { create: vi.fn() },
    provisioning_jobs: { findFirst: vi.fn(), create: vi.fn() },
    tenant_onboarding_history: { create: vi.fn() },
    platform_audit_logs: { create: vi.fn() },
  };
  const tx = {
    clinics: { create: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    profiles: { upsert: vi.fn() },
    branches: { create: vi.fn() },
    clinic_branches: { count: vi.fn(), create: vi.fn() },
    doctor_specialties: { createMany: vi.fn() },
  };
  return {
    mockRequireAppOwner: vi.fn(),
    mockCreateUserAccount: vi.fn(),
    mockCreateUserWithPassword: vi.fn(),
    mockRollbackAuthUser: vi.fn(),
    mockSendSetPasswordLink: vi.fn(),
    mockRevalidatePath: vi.fn(),
    mockCheckTenantOwnerEmailInCore: vi.fn(),
    mockSubmitTenantRegistration: vi.fn(),
    mockApproveTenantRegistration: vi.fn(),
    mockRejectTenantRegistration: vi.fn(),
    mockCreateDirectTenantInCore: vi.fn(),
    mockProcessProvisioningJobById: vi.fn(),
    mockRetryFailedProvisioning: vi.fn(),
    mockEvictTenantPrisma: vi.fn(),
    mockCoreTx: coreTx,
    mockPrismaCore: {
      users: { findUnique: vi.fn(), findFirst: vi.fn() },
      subscription_plans: { findFirst: vi.fn() },
      specialties: { findFirst: vi.fn(), findMany: vi.fn() },
      countries: { findFirst: vi.fn() },
      currencies: { findFirst: vi.fn() },
      tenant_registrations: { findFirst: vi.fn() },
      tenants: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        deleteMany: vi.fn(),
      },
      tenant_subscriptions: { findUnique: vi.fn() },
      tenant_memberships: { updateMany: vi.fn(async () => ({ count: 1 })) },
      $transaction: vi.fn(
        async (fn: (client: typeof coreTx) => Promise<unknown>) => fn(coreTx),
      ),
    },
    mockTx: tx,
    mockPrisma: {
      profiles: { findFirst: vi.fn(), findUnique: vi.fn() },
      clinics: { updateMany: vi.fn() },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/db/core-prisma", () => ({ prismaCore: mockPrismaCore }));
vi.mock("@/lib/provisioning/tenant-existence", () => ({
  checkTenantOwnerEmailInCore: (...args: unknown[]) =>
    mockCheckTenantOwnerEmailInCore(...args),
}));
vi.mock("@/lib/provisioning/registration-service", () => ({
  submitTenantRegistration: (...args: unknown[]) =>
    mockSubmitTenantRegistration(...args),
  approveTenantRegistration: (...args: unknown[]) =>
    mockApproveTenantRegistration(...args),
  rejectTenantRegistration: (...args: unknown[]) =>
    mockRejectTenantRegistration(...args),
  createDirectTenantInCore: (...args: unknown[]) =>
    mockCreateDirectTenantInCore(...args),
}));
vi.mock("@/lib/provisioning/provisioning-worker", () => ({
  processProvisioningJobById: (...args: unknown[]) =>
    mockProcessProvisioningJobById(...args),
  retryFailedProvisioning: (...args: unknown[]) =>
    mockRetryFailedProvisioning(...args),
}));
vi.mock("@/lib/db/tenant-prisma", () => ({
  evictTenantPrisma: (...args: unknown[]) => mockEvictTenantPrisma(...args),
}));
vi.mock("@/lib/provisioning/migration-manifest", () => ({
  getLatestTenantMigrationVersion: () => "0001",
}));
vi.mock("@/lib/app-owner-auth", () => ({
  requireAppOwner: mockRequireAppOwner,
}));
vi.mock("@/lib/invitations", () => ({
  createUserAccount: mockCreateUserAccount,
  createUserAccountWithPassword: mockCreateUserWithPassword,
  rollbackAuthUser: mockRollbackAuthUser,
  sendSetPasswordLink: mockSendSetPasswordLink,
}));
vi.mock("@/lib/auth", () => ({
  getSupabaseSession: vi.fn(),
  getTenantInfo: vi.fn(),
}));
vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "https://example.supabase.co", anonKey: "k" }),
}));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ getAll: () => [], set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => ({ get: () => null })),
}));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));
vi.mock("next-intl/server", () => ({ getLocale: vi.fn(async () => "en") }));

import {
  checkTenantEmailAvailabilityAction,
  checkTenantRequestStatusAction,
  requestTenantAccountAction,
} from "../auth";
import {
  approveTenantRequest,
  assignTenantPlan,
  createTenant,
  rejectTenantRequest,
  retryTenantProvisioning,
} from "../app-owner/tenants";

const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "33333333-3333-4333-8333-333333333333";
const AUTH_USER_ID = "44444444-4444-4444-8444-444444444444";
const SUB_ID = "55555555-5555-4555-8555-555555555555";
const SPECIALTY_ID = "66666666-6666-4666-8666-666666666666";
const CORE_USER_ID = "77777777-7777-4777-8777-777777777777";
const ADMIN_CORE_ID = "88888888-8888-4888-8888-888888888888";
const COUNTRY_ID = "99999999-9999-4999-8999-999999999999";
const CURRENCY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeProfileRow(overrides: Record<string, unknown> = {}) {
  return {
    id: OWNER_ID,
    auth_user_id: AUTH_USER_ID,
    tenant_id: TENANT_ID,
    clinic_id: TENANT_ID,
    branch_id: null,
    full_name: "Dr. Sara Ali",
    email: "sara@clinic.com",
    phone: "+201001234567",
    specialty: null,
    role: "owner",
    is_owner: true,
    status: "inactive",
    is_profile_completed: false,
    created_at: new Date("2026-06-01T00:00:00Z"),
    ...overrides,
  };
}

function makeSubscriptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SUB_ID,
    tenant_id: TENANT_ID,
    plan_id: PLAN_ID,
    plan: {
      id: PLAN_ID,
      name: "Pro",
      billing_period: "monthly",
      price: 99,
      currency: "USD",
    },
    start_date: new Date("2026-06-01T00:00:00Z"),
    end_date: null,
    renewal_date: null,
    activated_at: null,
    grace_period_days: 7,
    status: "pending_approval",
    billing_cycle: "monthly",
    price: 99,
    discount_amount: null,
    currency: "USD",
    payment_status: "pending",
    payment_reference: null,
    notes: null,
    created_at: new Date("2026-06-01T00:00:00Z"),
    updated_at: new Date("2026-06-01T00:00:00Z"),
    ...overrides,
  };
}

function makeCoreTenantSnapshotRow(
  subOverrides: Record<string, unknown> = {},
  tenantOverrides: Record<string, unknown> = {},
) {
  return {
    id: TENANT_ID,
    owner_user_id: CORE_USER_ID,
    status: "active",
    owner: {
      id: CORE_USER_ID,
      auth_user_id: AUTH_USER_ID,
      email: "sara@clinic.com",
      full_name: "Dr. Sara Ali",
      phone: "+201001234567",
      status: "active",
      created_at: new Date("2026-06-01T00:00:00Z"),
    },
    subscription: makeSubscriptionRow(subOverrides),
    ...tenantOverrides,
  };
}

describe("tenant request & app_owner approval actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  describe("checkTenantEmailAvailabilityAction", () => {
    it("returns available=true when email is not registered in clinic_core", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });

      const res = await checkTenantEmailAvailabilityAction("New@Clinic.com");
      expect(res).toEqual({ available: true });
      expect(mockCheckTenantOwnerEmailInCore).toHaveBeenCalledWith(
        "New@Clinic.com",
        { cleanupOrphan: false },
      );
    });

    it("returns available=false with conflictCode when email exists in clinic_core", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: true,
        conflictCode: "pending_approval",
        message:
          "A clinic account request with this email is already pending review. Use Track Request Status to check its progress.",
      });

      const res = await checkTenantEmailAvailabilityAction("sara@clinic.com");
      expect(res).toEqual({
        available: false,
        conflictCode: "pending_approval",
        message:
          "A clinic account request with this email is already pending review. Use Track Request Status to check its progress.",
      });
    });

    it("returns available=null for invalid email format without hitting clinic_core", async () => {
      const res = await checkTenantEmailAvailabilityAction("not-an-email");
      expect(res).toMatchObject({ available: null });
      expect(mockCheckTenantOwnerEmailInCore).not.toHaveBeenCalled();
    });
  });

  describe("requestTenantAccountAction", () => {
    const validRequest = {
      fullName: "Dr. Sara Ali",
      email: "Sara@Clinic.com",
      phone: "+201001234567",
      password: "Password123!",
      confirmPassword: "Password123!",
      clinicName: "Al Noor Clinic",
      registrationNumber: "REG-99",
      clinicEmail: "",
      clinicPhone: "",
      countryId: COUNTRY_ID,
      currencyId: CURRENCY_ID,
      specialtyId: SPECIALTY_ID,
      planId: PLAN_ID,
    };

    it("rejects duplicate emails in clinic_core before creating an auth user", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: true,
        conflictCode: "pending_approval",
        message:
          "A clinic account request with this email is already pending review. Use Track Request Status to check its progress.",
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.specialties.findFirst.mockResolvedValueOnce({
        id: SPECIALTY_ID,
      });
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce({
        id: COUNTRY_ID,
      });
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });

      const res = await requestTenantAccountAction(validRequest);
      expect(res).toEqual({
        error:
          "A clinic account request with this email is already pending review. Use Track Request Status to check its progress.",
        fieldErrors: {
          email:
            "A clinic account request with this email is already pending review. Use Track Request Status to check its progress.",
        },
        conflictCode: "pending_approval",
      });
      expect(mockCheckTenantOwnerEmailInCore).toHaveBeenCalledWith(
        "sara@clinic.com",
        { cleanupOrphan: true },
      );
      expect(mockCreateUserWithPassword).not.toHaveBeenCalled();
    });

    it("rejects when selected clinic specialty is unavailable", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.specialties.findFirst.mockResolvedValueOnce(null);
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce({
        id: COUNTRY_ID,
      });
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });

      const res = await requestTenantAccountAction(validRequest);
      expect(res).toEqual({
        error: "Selected clinic specialty is not available.",
        fieldErrors: {
          specialtyId: "Selected clinic specialty is not available.",
        },
      });
      expect(mockCreateUserWithPassword).not.toHaveBeenCalled();
    });

    it("rejects when selected country or currency is unavailable", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.specialties.findFirst.mockResolvedValueOnce({
        id: SPECIALTY_ID,
      });
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce(null);
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });

      const res = await requestTenantAccountAction(validRequest);
      expect(res).toEqual({
        error: "Selected country is not available.",
        fieldErrors: {
          countryId: "Selected country is not available.",
        },
      });
      expect(mockCreateUserWithPassword).not.toHaveBeenCalled();
    });

    it("never leaks raw '{}' error messages from Supabase Auth", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.specialties.findFirst.mockResolvedValueOnce({
        id: SPECIALTY_ID,
      });
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce({
        id: COUNTRY_ID,
      });
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });
      mockCreateUserWithPassword.mockRejectedValueOnce(new Error("{}"));

      const res = await requestTenantAccountAction(validRequest);
      expect(res).toEqual({
        error: "Failed to create account request.",
      });
    });

    it("creates pending_approval tenant via submitTenantRegistration in clinic_core and returns scoped subscription + profile", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.specialties.findFirst.mockResolvedValueOnce({
        id: SPECIALTY_ID,
      });
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce({
        id: COUNTRY_ID,
      });
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });
      mockCreateUserWithPassword.mockResolvedValueOnce({
        user: { id: AUTH_USER_ID },
      });
      mockSubmitTenantRegistration.mockResolvedValueOnce({
        tenantId: TENANT_ID,
        tenantCode: "TNT-0004",
        requestRef: "REQ-2026-0007",
        slug: "al_noor_clinic",
        status: "pending_approval",
        subscription: makeSubscriptionRow({
          tenant_id: TENANT_ID,
          start_date: "2026-06-01T00:00:00.000Z",
          created_at: "2026-06-01T00:00:00.000Z",
          updated_at: "2026-06-01T00:00:00.000Z",
        }),
        profile: makeProfileRow({
          created_at: "2026-06-01T00:00:00.000Z",
        }),
      });

      const res = await requestTenantAccountAction(validRequest);

      expect(res).toMatchObject({
        success: true,
        tenantCode: "TNT-0004",
        requestRef: "REQ-2026-0007",
        clinicName: "Al Noor Clinic",
        email: "sara@clinic.com",
        subscription: {
          id: SUB_ID,
          tenant_id: TENANT_ID,
          plan_id: PLAN_ID,
          status: "pending_approval",
          payment_status: "pending",
          plan: { id: PLAN_ID, name: "Pro", price: 99, currency: "USD" },
        },
        profile: {
          id: OWNER_ID,
          auth_user_id: AUTH_USER_ID,
          tenant_id: TENANT_ID,
          clinic_id: TENANT_ID,
          email: "sara@clinic.com",
          role: "owner",
          is_owner: true,
        },
      });
    });

    it("rolls back auth user if clinic_core registration fails", async () => {
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.specialties.findFirst.mockResolvedValueOnce({
        id: SPECIALTY_ID,
      });
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce({
        id: COUNTRY_ID,
      });
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });
      mockCreateUserWithPassword.mockResolvedValueOnce({
        user: { id: "auth-orphan" },
      });
      mockSubmitTenantRegistration.mockRejectedValueOnce(new Error("DB error"));

      const res = await requestTenantAccountAction(validRequest);
      expect(res).toEqual({
        error: "Failed to submit account request. Please try again.",
      });
      expect(mockRollbackAuthUser).toHaveBeenCalledWith("auth-orphan");
    });
  });

  describe("checkTenantRequestStatusAction", () => {
    it("returns details and latestInvoice from clinic_core when request_ref and owner email match", async () => {
      mockPrismaCore.tenant_registrations.findFirst.mockResolvedValueOnce({
        request_ref: "REQ-2026-0007",
        clinic_name: "Al Noor Clinic",
        applicant_email: "sara@clinic.com",
        created_at: new Date("2026-06-01T00:00:00Z"),
        reviewed_at: null,
        rejection_reason: null,
        requested_plan: { name: "Pro" },
        tenant: {
          tenant_name: "Al Noor Clinic",
          status: "pending_approval",
          owner: { email: "sara@clinic.com" },
          subscription: {
            payment_status: "pending",
            start_date: new Date("2026-06-01T00:00:00Z"),
            end_date: null,
            plan: { name: "Pro" },
          },
          billing_invoices: [
            {
              invoice_number: "PINV-2026-00001",
              status: "open",
              total_amount: 99,
              amount_paid: 0,
              currency: "USD",
              due_date: new Date("2026-06-08T00:00:00Z"),
              paid_at: null,
            },
          ],
        },
      });

      const ok = await checkTenantRequestStatusAction({
        requestRef: "req-2026-0007",
        email: "SARA@clinic.com",
      });
      expect(ok).toMatchObject({
        success: true,
        request: {
          requestRef: "REQ-2026-0007",
          clinicName: "Al Noor Clinic",
          status: "pending_approval",
          planName: "Pro",
          latestInvoice: {
            invoiceNumber: "PINV-2026-00001",
            status: "open",
            totalAmount: 99,
            amountPaid: 0,
            currency: "USD",
          },
        },
      });

      mockPrismaCore.tenant_registrations.findFirst.mockResolvedValueOnce({
        request_ref: "REQ-2026-0007",
        applicant_email: "sara@clinic.com",
        tenant: { owner: { email: "sara@clinic.com" } },
      });
      const mismatch = await checkTenantRequestStatusAction({
        requestRef: "REQ-2026-0007",
        email: "other@clinic.com",
      });
      expect(mismatch).toEqual({
        error:
          "No matching request found for that reference number and email.",
      });
    });
  });

  describe("createTenant", () => {
    it("creates tenant + subscription in clinic_core and immediately runs provisioning job", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      mockCheckTenantOwnerEmailInCore.mockResolvedValueOnce({
        exists: false,
        cleanedOrphan: false,
      });
      mockPrismaCore.subscription_plans.findFirst.mockResolvedValueOnce({
        id: PLAN_ID,
      });
      mockPrismaCore.countries.findFirst.mockResolvedValueOnce({
        id: COUNTRY_ID,
      });
      mockPrismaCore.currencies.findFirst.mockResolvedValueOnce({
        id: CURRENCY_ID,
      });
      mockCreateUserAccount.mockResolvedValueOnce({
        user: { id: AUTH_USER_ID },
        tempPassword: "TempPass!23",
      });
      mockCreateDirectTenantInCore.mockResolvedValueOnce({
        tenantId: TENANT_ID,
        tenantCode: "TNT-0010",
        schemaName: "al_noor_clinic_a1b2c3d4_clinic_schema",
        subscriptionId: SUB_ID,
        jobId: "job-10",
      });
      mockProcessProvisioningJobById.mockResolvedValueOnce({
        claimed: true,
        status: "completed",
      });
      mockPrismaCore.tenants.findUnique.mockResolvedValueOnce(
        makeCoreTenantSnapshotRow({
          status: "active",
          payment_status: "succeeded",
        }),
      );

      const res = await createTenant({
        owner: {
          full_name: "Dr. Sara Ali",
          email: "sara@clinic.com",
          phone: "+201001234567",
        },
        clinic: {
          name: "Al Noor Clinic",
          registration_number: "",
          email: "",
          phone: "",
          country_id: COUNTRY_ID,
          currency_id: CURRENCY_ID,
        },
        plan_id: PLAN_ID,
        branch: { name: "Main Branch", address: "", phone: "" },
        specialtyIds: [],
      });

      expect(res).toMatchObject({
        success: true,
        tenantId: TENANT_ID,
        tempPassword: "TempPass!23",
        ownerEmail: "sara@clinic.com",
        schemaName: "al_noor_clinic_a1b2c3d4_clinic_schema",
        provisioningStatus: "completed",
        subscription: {
          tenant_id: TENANT_ID,
          status: "active",
          payment_status: "paid",
        },
        profile: {
          auth_user_id: AUTH_USER_ID,
          tenant_id: TENANT_ID,
          status: "active",
          is_profile_completed: true,
        },
      });
      expect(mockCreateDirectTenantInCore).toHaveBeenCalledWith(
        expect.objectContaining({
          authUserId: AUTH_USER_ID,
          ownerEmail: "sara@clinic.com",
          clinicName: "Al Noor Clinic",
          countryId: COUNTRY_ID,
          currencyId: CURRENCY_ID,
          planId: PLAN_ID,
          branchName: "Main Branch",
        }),
      );
      expect(mockProcessProvisioningJobById).toHaveBeenCalledWith("job-10");
    });
  });

  describe("approveTenantRequest, rejectTenantRequest, retryTenantProvisioning & assignTenantPlan", () => {
    it("blocks non-app_owner callers from approving", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: "owner-1",
        role: "owner",
        email: "owner@clinic.com",
      });

      const res = await approveTenantRequest({
        tenantId: TENANT_ID,
        planId: PLAN_ID,
        clinicStatus: "active",
        billingCycle: "monthly",
        price: 99,
        currency: "USD",
        startDate: "2026-06-01",
        endDate: "2026-07-01",
        gracePeriodDays: 7,
        paymentStatus: "succeeded",
      });

      expect(res).toEqual({
        error: "Only the platform app-owner can approve tenant requests.",
      });
    });

    it("activates tenant in clinic_core, locks schema_name, runs provisioning immediately, and returns snapshot", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      mockApproveTenantRegistration.mockResolvedValueOnce({
        tenantId: TENANT_ID,
        tenantCode: "TNT-0007",
        schemaName: "al_noor_clinic_a1b2c3d4_clinic_schema",
        subscriptionId: SUB_ID,
        jobId: "job-1",
        deduplicatedJob: false,
      });
      mockProcessProvisioningJobById.mockResolvedValueOnce({
        claimed: true,
        status: "completed",
      });
      mockPrismaCore.tenants.findUnique.mockResolvedValueOnce(
        makeCoreTenantSnapshotRow({
          status: "active",
          payment_status: "succeeded",
          payment_reference: "TX-123",
        }),
      );

      const res = await approveTenantRequest({
        tenantId: TENANT_ID,
        planId: PLAN_ID,
        clinicStatus: "active",
        billingCycle: "monthly",
        price: 99,
        discount: 10,
        currency: "USD",
        startDate: "2026-06-01",
        endDate: "2026-07-01",
        gracePeriodDays: 7,
        paymentStatus: "succeeded",
        paymentReference: "TX-123",
      });

      expect(res).toMatchObject({
        success: true,
        schemaName: "al_noor_clinic_a1b2c3d4_clinic_schema",
        provisioningStatus: "completed",
        subscription: {
          tenant_id: TENANT_ID,
          status: "active",
          payment_status: "paid",
        },
        profile: {
          id: CORE_USER_ID,
          auth_user_id: AUTH_USER_ID,
          status: "active",
        },
      });
      expect(mockApproveTenantRegistration).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          planId: PLAN_ID,
          paymentStatus: "succeeded",
          paymentReference: "TX-123",
          discount: 10,
        }),
      );
      expect(mockProcessProvisioningJobById).toHaveBeenCalledWith("job-1");
    });

    it("sanitizes PrismaClientValidationError into a clean message instead of leaking raw invocation dumps", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      const prismaErr = new Error(
        "Invalid `prisma.tenant_registrations.update()` invocation:\n\nUnknown argument `schema_name`. Available options are marked with ?.",
      );
      prismaErr.name = "PrismaClientValidationError";
      mockApproveTenantRegistration.mockRejectedValueOnce(prismaErr);

      const res = await approveTenantRequest({
        tenantId: TENANT_ID,
        planId: PLAN_ID,
        clinicStatus: "active",
        billingCycle: "monthly",
        price: 99,
        currency: "USD",
        startDate: "2026-06-01",
        endDate: "2026-07-01",
        gracePeriodDays: 7,
        paymentStatus: "succeeded",
      });

      expect(res).toEqual({
        error:
          "Database client schema mismatch detected. Please regenerate Prisma clients and restart the server.",
      });
    });

    it("preserves clean domain error messages thrown during approval", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      mockApproveTenantRegistration.mockRejectedValueOnce(
        new Error("Selected subscription plan is not active."),
      );

      const res = await approveTenantRequest({
        tenantId: TENANT_ID,
        planId: PLAN_ID,
        clinicStatus: "active",
        billingCycle: "monthly",
        price: 99,
        currency: "USD",
        startDate: "2026-06-01",
        endDate: "2026-07-01",
        gracePeriodDays: 7,
        paymentStatus: "succeeded",
      });

      expect(res).toEqual({
        error: "Selected subscription plan is not active.",
      });
    });

    it("rejects a pending_approval request in clinic_core, cancels subscription, and returns scoped snapshot", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      mockRejectTenantRegistration.mockResolvedValueOnce({
        tenantId: TENANT_ID,
        status: "rejected",
      });
      mockPrismaCore.tenants.findUnique.mockResolvedValueOnce(
        makeCoreTenantSnapshotRow(
          { status: "cancelled" },
          { status: "rejected" },
        ),
      );

      const res = await rejectTenantRequest({
        tenantId: TENANT_ID,
        reason: "Missing license number",
      });

      expect(res).toMatchObject({
        success: true,
        subscription: {
          tenant_id: TENANT_ID,
          status: "cancelled",
        },
        profile: {
          auth_user_id: AUTH_USER_ID,
        },
      });
      expect(mockRejectTenantRegistration).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          actorUserId: ADMIN_CORE_ID,
          reason: "Missing license number",
        }),
      );
    });

    it("retryTenantProvisioning re-enqueues failed job if needed and runs processProvisioningJobById", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      mockPrismaCore.tenants.findUnique.mockResolvedValueOnce({
        id: TENANT_ID,
        schema_name: "al_noor_clinic_a1b2c3d4_clinic_schema",
        provisioning_status: "failed",
        provisioning_jobs: [],
      });
      mockRetryFailedProvisioning.mockResolvedValueOnce({
        job: {
          id: "job-retry-1",
          schema_name: "al_noor_clinic_a1b2c3d4_clinic_schema",
        },
      });
      mockProcessProvisioningJobById.mockResolvedValueOnce({
        claimed: true,
        status: "completed",
      });

      const res = await retryTenantProvisioning(TENANT_ID);

      expect(res).toEqual({
        success: true,
        schemaName: "al_noor_clinic_a1b2c3d4_clinic_schema",
      });
      expect(mockRetryFailedProvisioning).toHaveBeenCalledWith(
        TENANT_ID,
        ADMIN_CORE_ID,
      );
      expect(mockProcessProvisioningJobById).toHaveBeenCalledWith("job-retry-1");
    });

    it("assignTenantPlan updates clinic_core subscription and returns scoped snapshot", async () => {
      mockRequireAppOwner.mockResolvedValueOnce({
        id: ADMIN_CORE_ID,
        role: "app_owner",
        platformRole: "platform_owner",
        email: "platform@clinic.com",
      });
      // 1st findUnique -> resolveCoreTenantId
      mockPrismaCore.tenants.findUnique
        .mockResolvedValueOnce({ id: TENANT_ID })
        // 2nd findUnique -> buildCoreTenantSnapshot
        .mockResolvedValueOnce(
          makeCoreTenantSnapshotRow({
            status: "active",
            payment_status: "succeeded",
          }),
        );
      mockPrismaCore.tenant_subscriptions.findUnique.mockResolvedValueOnce({
        id: SUB_ID,
        tenant_id: TENANT_ID,
        payment_status: "pending",
        payment_reference: null,
        activated_at: null,
        start_date: new Date("2026-06-01T00:00:00Z"),
        end_date: null,
        grace_period_days: 7,
      });
      mockCoreTx.tenant_subscriptions.update.mockResolvedValueOnce({
        id: SUB_ID,
        tenant_id: TENANT_ID,
      });

      const res = await assignTenantPlan({
        tenant_id: TENANT_ID,
        plan_id: PLAN_ID,
        billing_cycle: "monthly",
        price: 99,
        currency: "USD",
        status: "active",
        payment_status: "succeeded",
      });

      expect(res).toMatchObject({
        success: true,
        subscription: {
          tenant_id: TENANT_ID,
          status: "active",
          payment_status: "paid",
        },
        profile: {
          auth_user_id: AUTH_USER_ID,
        },
      });
      expect(mockCoreTx.tenant_subscriptions.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenant_id: TENANT_ID },
        }),
      );
      expect(mockCoreTx.billing_payments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tenant_id: TENANT_ID,
            status: "succeeded",
          }),
        }),
      );
    });
  });
});
