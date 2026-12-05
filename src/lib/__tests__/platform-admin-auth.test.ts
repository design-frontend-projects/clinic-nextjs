import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetUser,
  mockCoreUsersFindUnique,
  mockProfilesFindFirst,
  mockProfilesFindUnique,
  mockRedirect,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockCoreUsersFindUnique: vi.fn(),
  mockProfilesFindFirst: vi.fn(),
  mockProfilesFindUnique: vi.fn(),
  mockRedirect: vi.fn((arg: { href: string; locale: string }) => {
    throw new Error(`NEXT_REDIRECT:${arg.locale}:${arg.href}`);
  }),
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  };
});

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    getAll: () => [],
    get: () => undefined,
    set: vi.fn(),
  })),
}));

vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(async () => "en"),
}));

vi.mock("@/i18n/routing", () => ({
  redirect: mockRedirect,
}));

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "https://example.supabase.co", anonKey: "k" }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    users: {
      findUnique: mockCoreUsersFindUnique,
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    profiles: {
      findFirst: mockProfilesFindFirst,
      findUnique: mockProfilesFindUnique,
    },
    profile_branches: {
      findMany: vi.fn(async () => []),
    },
    clinics: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
    },
    tenant_subscriptions: {
      findUnique: vi.fn(async () => null),
    },
    clinic_branches: {
      findFirst: vi.fn(async () => null),
    },
  },
}));

import { getTenantInfo } from "@/lib/auth";
import { isAppOwner, requireAppOwner } from "@/lib/app-owner-auth";
import { PLATFORM_ADMIN_ROLES } from "@/lib/role-resolution";

describe("clinic_core.users platform admin auth resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: "auth-user-1", email: "admin@platform.test" } },
      error: null,
    });
  });

  it("resolves every valid active PlatformAdminRole without requiring a public.profiles row", async () => {
    for (const platformRole of PLATFORM_ADMIN_ROLES) {
      vi.clearAllMocks();
      mockGetUser.mockResolvedValue({
        data: { user: { id: "auth-user-1" } },
        error: null,
      });
      mockCoreUsersFindUnique.mockResolvedValue({
        id: "core-user-1",
        auth_user_id: "auth-user-1",
        email: "owner@platform.test",
        full_name: "Platform Admin",
        is_platform_admin: true,
        platform_role: platformRole,
        status: "active",
      });

      const tenant = await getTenantInfo();
      expect(tenant).toMatchObject({
        userId: "auth-user-1",
        profileId: "core-user-1",
        role: "app_owner",
        isPlatformAdmin: true,
        platformRole,
        clinicId: null,
        access: { allowed: true, warning: null },
      });
      expect(mockProfilesFindFirst).not.toHaveBeenCalled();

      const admin = await requireAppOwner();
      expect(admin).toEqual({
        id: "core-user-1",
        role: "app_owner",
        isPlatformAdmin: true,
        platformRole,
        full_name: "Platform Admin",
        email: "owner@platform.test",
        status: "active",
      });
      expect(mockProfilesFindUnique).not.toHaveBeenCalled();

      await expect(isAppOwner()).resolves.toBe(true);
    }
  });

  it("does not treat is_platform_admin=true with null platform_role as a platform admin", async () => {
    mockCoreUsersFindUnique.mockResolvedValue({
      id: "core-user-2",
      auth_user_id: "auth-user-1",
      email: "user@clinic.test",
      full_name: "Clinic User",
      is_platform_admin: true,
      platform_role: null,
      status: "active",
    });
    mockProfilesFindFirst.mockResolvedValue({
      id: "profile-2",
      role: "doctor",
      full_name: "Dr. User",
      email: "user@clinic.test",
      is_profile_completed: true,
      tenant_id: null,
      is_owner: false,
      status: "active",
      branch_id: null,
      user_roles: [],
    });
    mockProfilesFindUnique.mockResolvedValue({
      id: "profile-2",
      role: "doctor",
      full_name: "Dr. User",
      email: "user@clinic.test",
      status: "active",
      user_roles: [],
    });

    const tenant = await getTenantInfo();
    expect(tenant?.role).toBe("doctor");
    expect(tenant?.isPlatformAdmin).toBe(false);
    expect(tenant?.platformRole).toBeNull();

    await expect(isAppOwner()).resolves.toBe(false);
    await expect(requireAppOwner()).rejects.toThrow("NEXT_REDIRECT:en:/doctor");
  });

  it("blocks legacy public.profiles app_owner elevation when clinic_core.users has is_platform_admin=false", async () => {
    mockCoreUsersFindUnique.mockResolvedValue({
      id: "core-user-3",
      auth_user_id: "auth-user-1",
      email: "revoked@platform.test",
      full_name: "Revoked Admin",
      is_platform_admin: false,
      platform_role: "platform_owner",
      status: "active",
    });
    mockProfilesFindFirst.mockResolvedValue({
      id: "profile-3",
      role: "app_owner",
      full_name: "Revoked Admin",
      email: "revoked@platform.test",
      is_profile_completed: true,
      tenant_id: null,
      is_owner: false,
      status: "active",
      branch_id: null,
      user_roles: [],
    });
    mockProfilesFindUnique.mockResolvedValue({
      id: "profile-3",
      role: "app_owner",
      full_name: "Revoked Admin",
      email: "revoked@platform.test",
      status: "active",
      user_roles: [],
    });

    const tenant = await getTenantInfo();
    expect(tenant?.role).toBe("");
    expect(tenant?.isPlatformAdmin).toBe(false);

    await expect(isAppOwner()).resolves.toBe(false);
    await expect(requireAppOwner()).rejects.toThrow("NEXT_REDIRECT:en:/");
  });

  it("denies inactive and blocked clinic_core platform admins across getTenantInfo, requireAppOwner, and isAppOwner", async () => {
    for (const status of ["inactive", "blocked"] as const) {
      vi.clearAllMocks();
      mockGetUser.mockResolvedValue({
        data: { user: { id: "auth-user-1" } },
        error: null,
      });
      mockCoreUsersFindUnique.mockResolvedValue({
        id: "core-user-4",
        auth_user_id: "auth-user-1",
        email: "locked@platform.test",
        full_name: "Locked Admin",
        is_platform_admin: true,
        platform_role: "platform_admin",
        status,
      });

      const tenant = await getTenantInfo();
      expect(tenant?.role).toBe("app_owner");
      expect(tenant?.access).toEqual({
        allowed: false,
        code: status === "blocked" ? "account_blocked" : "account_inactive",
      });

      await expect(isAppOwner()).resolves.toBe(false);
      await expect(requireAppOwner()).rejects.toThrow("NEXT_REDIRECT:en:/sign-in");
    }
  });

  it("falls back to legacy public.profiles app_owner only when no clinic_core.users row exists", async () => {
    mockCoreUsersFindUnique.mockResolvedValue(null);
    mockProfilesFindFirst.mockResolvedValue({
      id: "legacy-profile-1",
      role: "app_owner",
      full_name: "Legacy App Owner",
      email: "legacy@platform.test",
      is_profile_completed: true,
      tenant_id: null,
      is_owner: false,
      status: "active",
      branch_id: null,
      user_roles: [],
    });
    mockProfilesFindUnique.mockResolvedValue({
      id: "legacy-profile-1",
      role: "app_owner",
      full_name: "Legacy App Owner",
      email: "legacy@platform.test",
      status: "active",
      user_roles: [],
    });

    const tenant = await getTenantInfo();
    expect(tenant?.role).toBe("app_owner");
    expect(tenant?.isPlatformAdmin).toBe(true);
    expect(tenant?.platformRole).toBeNull();
    expect(tenant?.access).toEqual({ allowed: true, warning: null });

    const admin = await requireAppOwner();
    expect(admin).toEqual({
      id: "legacy-profile-1",
      role: "app_owner",
      isPlatformAdmin: true,
      platformRole: null,
      full_name: "Legacy App Owner",
      email: "legacy@platform.test",
      status: "active",
    });

    await expect(isAppOwner()).resolves.toBe(true);
  });
});
