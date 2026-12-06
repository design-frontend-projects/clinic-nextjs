import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockDeleteUser,
  mockCoreUsersDeleteMany,
  mockPublicProfilesDeleteMany,
  mockTenantProfilesDeleteMany,
  mockGetTenantDb,
} = vi.hoisted(() => {
  const tenantProfilesDeleteMany = vi.fn(async () => ({ count: 1 }));
  return {
    mockDeleteUser: vi.fn(async () => ({ data: {}, error: null })),
    mockCoreUsersDeleteMany: vi.fn(async () => ({ count: 1 })),
    mockPublicProfilesDeleteMany: vi.fn(async () => ({ count: 1 })),
    mockTenantProfilesDeleteMany: tenantProfilesDeleteMany,
    mockGetTenantDb: vi.fn(() => ({
      profiles: {
        deleteMany: tenantProfilesDeleteMany,
      },
    })),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(() => ({
    auth: {
      admin: {
        deleteUser: mockDeleteUser,
      },
    },
  })),
}));

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: vi.fn(() => ({
    url: "https://example.supabase.co",
    anonKey: "anon-key",
  })),
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    users: {
      deleteMany: mockCoreUsersDeleteMany,
    },
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    profiles: {
      deleteMany: mockPublicProfilesDeleteMany,
    },
  },
}));

vi.mock("@/lib/db/tenant-context", () => ({
  getTenantDb: mockGetTenantDb,
}));

vi.mock("@/i18n/routing", () => ({
  routing: { defaultLocale: "en" },
}));

import { rollbackAuthUser } from "@/lib/invitations";

describe("rollbackAuthUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("cleans up tenant schema profile, core user, public profile, and auth user when schemaName is provided", async () => {
    await rollbackAuthUser("user-1", "fezo_600c3c01_clinic_schema");

    expect(mockGetTenantDb).toHaveBeenCalledWith("fezo_600c3c01_clinic_schema");
    expect(mockTenantProfilesDeleteMany).toHaveBeenCalledWith({
      where: { auth_user_id: "user-1" },
    });
    expect(mockCoreUsersDeleteMany).toHaveBeenCalledWith({
      where: { auth_user_id: "user-1" },
    });
    expect(mockPublicProfilesDeleteMany).toHaveBeenCalledWith({
      where: { auth_user_id: "user-1" },
    });
    expect(mockDeleteUser).toHaveBeenCalledWith("user-1");
  });

  it("skips tenant schema cleanup when schemaName is omitted", async () => {
    await rollbackAuthUser("user-2");

    expect(mockGetTenantDb).not.toHaveBeenCalled();
    expect(mockTenantProfilesDeleteMany).not.toHaveBeenCalled();
    expect(mockCoreUsersDeleteMany).toHaveBeenCalledWith({
      where: { auth_user_id: "user-2" },
    });
    expect(mockPublicProfilesDeleteMany).toHaveBeenCalledWith({
      where: { auth_user_id: "user-2" },
    });
    expect(mockDeleteUser).toHaveBeenCalledWith("user-2");
  });
});
