import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCoreUserFindFirst,
  mockCoreUserDeleteMany,
  mockRegistrationFindFirst,
  mockGetUserById,
} = vi.hoisted(() => ({
  mockCoreUserFindFirst: vi.fn(),
  mockCoreUserDeleteMany: vi.fn(),
  mockRegistrationFindFirst: vi.fn(),
  mockGetUserById: vi.fn(),
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    users: {
      findFirst: (...args: unknown[]) => mockCoreUserFindFirst(...args),
      deleteMany: (...args: unknown[]) => mockCoreUserDeleteMany(...args),
    },
    tenant_registrations: {
      findFirst: (...args: unknown[]) => mockRegistrationFindFirst(...args),
    },
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => ({
    auth: {
      admin: {
        getUserById: (...args: unknown[]) => mockGetUserById(...args),
      },
    },
  }),
}));

import { checkTenantOwnerEmailInCore } from "@/lib/provisioning/tenant-existence";

const CORE_USER_ID = "11111111-1111-4111-8111-111111111111";
const AUTH_USER_ID = "22222222-2222-4222-8222-222222222222";
const TENANT_ID = "33333333-3333-4333-8333-333333333333";

describe("checkTenantOwnerEmailInCore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns exists=false when email is not present in clinic_core.users or tenant_registrations", async () => {
    mockCoreUserFindFirst.mockResolvedValueOnce(null);
    mockRegistrationFindFirst.mockResolvedValueOnce(null);

    const res = await checkTenantOwnerEmailInCore("NewClinic@Example.com");
    expect(res).toEqual({ exists: false, cleanedOrphan: false });
    expect(mockGetUserById).not.toHaveBeenCalled();
  });

  it.each([
    ["pending_approval", "pending_approval"],
    ["provisioning", "provisioning"],
    ["rejected", "rejected"],
    ["suspended", "suspended"],
    ["archived", "archived"],
    ["active", "active_account"],
  ] as const)(
    "blocks existing owned tenant with status=%s -> conflictCode=%s without leaking clinic name or ref",
    async (tenantStatus, expectedCode) => {
      mockCoreUserFindFirst.mockResolvedValueOnce({
        id: CORE_USER_ID,
        auth_user_id: AUTH_USER_ID,
        is_platform_admin: false,
        status: "active",
        owned_tenants: [
          {
            id: TENANT_ID,
            status: tenantStatus,
            approval_status: "pending",
          },
        ],
        tenant_memberships: [],
      });
      mockRegistrationFindFirst.mockResolvedValueOnce(null);

      const res = await checkTenantOwnerEmailInCore("owner@clinic.com");
      expect(res).toMatchObject({
        exists: true,
        conflictCode: expectedCode,
      });
      if (res.exists) {
        expect(res.message).not.toContain("REQ-");
        expect(res.message).not.toContain(TENANT_ID);
      }
      expect(mockCoreUserDeleteMany).not.toHaveBeenCalled();
    },
  );

  it("blocks existing platform admin email with conflictCode=platform_admin", async () => {
    mockCoreUserFindFirst.mockResolvedValueOnce({
      id: CORE_USER_ID,
      auth_user_id: AUTH_USER_ID,
      is_platform_admin: true,
      status: "active",
      owned_tenants: [],
      tenant_memberships: [],
    });
    mockRegistrationFindFirst.mockResolvedValueOnce(null);

    const res = await checkTenantOwnerEmailInCore("admin@platform.com");
    expect(res).toMatchObject({
      exists: true,
      conflictCode: "platform_admin",
    });
  });

  it("treats verified orphan clinic_core.users row as available without deleting when cleanupOrphan=false", async () => {
    mockCoreUserFindFirst.mockResolvedValueOnce({
      id: CORE_USER_ID,
      auth_user_id: AUTH_USER_ID,
      is_platform_admin: false,
      status: "active",
      owned_tenants: [],
      tenant_memberships: [],
    });
    mockRegistrationFindFirst.mockResolvedValueOnce(null);
    mockGetUserById.mockResolvedValueOnce({
      data: { user: null },
      error: { status: 404, code: "user_not_found", message: "User not found" },
    });

    const res = await checkTenantOwnerEmailInCore("orphan@clinic.com", {
      cleanupOrphan: false,
    });
    expect(res).toEqual({ exists: false, cleanedOrphan: false });
    expect(mockCoreUserDeleteMany).not.toHaveBeenCalled();
  });

  it("auto-cleans verified orphan clinic_core.users row when cleanupOrphan=true", async () => {
    mockCoreUserFindFirst.mockResolvedValueOnce({
      id: CORE_USER_ID,
      auth_user_id: AUTH_USER_ID,
      is_platform_admin: false,
      status: "active",
      owned_tenants: [],
      tenant_memberships: [],
    });
    mockRegistrationFindFirst.mockResolvedValueOnce(null);
    mockGetUserById.mockResolvedValueOnce({
      data: { user: null },
      error: { status: 404, code: "user_not_found", message: "User not found" },
    });
    mockCoreUserDeleteMany.mockResolvedValueOnce({ count: 1 });

    const res = await checkTenantOwnerEmailInCore("orphan@clinic.com", {
      cleanupOrphan: true,
    });
    expect(res).toEqual({ exists: false, cleanedOrphan: true });
    expect(mockCoreUserDeleteMany).toHaveBeenCalledWith({
      where: { id: CORE_USER_ID },
    });
  });

  it("blocks (and never deletes) user with 0 tenants whose auth.users record still exists", async () => {
    mockCoreUserFindFirst.mockResolvedValueOnce({
      id: CORE_USER_ID,
      auth_user_id: AUTH_USER_ID,
      is_platform_admin: false,
      status: "active",
      owned_tenants: [],
      tenant_memberships: [],
    });
    mockRegistrationFindFirst.mockResolvedValueOnce(null);
    mockGetUserById.mockResolvedValueOnce({
      data: { user: { id: AUTH_USER_ID } },
      error: null,
    });

    const res = await checkTenantOwnerEmailInCore("unlinked@clinic.com", {
      cleanupOrphan: true,
    });
    expect(res).toMatchObject({
      exists: true,
      conflictCode: "active_account",
    });
    expect(mockCoreUserDeleteMany).not.toHaveBeenCalled();
  });

  it("falls back safely to blocking when auth.admin.getUserById errors transiently", async () => {
    mockCoreUserFindFirst.mockResolvedValueOnce({
      id: CORE_USER_ID,
      auth_user_id: AUTH_USER_ID,
      is_platform_admin: false,
      status: "active",
      owned_tenants: [],
      tenant_memberships: [],
    });
    mockRegistrationFindFirst.mockResolvedValueOnce(null);
    mockGetUserById.mockRejectedValueOnce(new Error("Network error"));

    const res = await checkTenantOwnerEmailInCore("maybe@clinic.com", {
      cleanupOrphan: true,
    });
    expect(res).toMatchObject({
      exists: true,
      conflictCode: "active_account",
    });
    expect(mockCoreUserDeleteMany).not.toHaveBeenCalled();
  });
});
