import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockExchangeCodeForSession,
  mockVerifyOtp,
  mockSignOut,
  mockLoadCoreUserByAuthId,
} = vi.hoisted(() => ({
  mockExchangeCodeForSession: vi.fn(),
  mockVerifyOtp: vi.fn(),
  mockSignOut: vi.fn(async () => ({ error: null })),
  mockLoadCoreUserByAuthId: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    getAll: () => [],
    set: vi.fn(),
  })),
}));

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseEnv: () => ({ url: "https://example.supabase.co", anonKey: "k" }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      exchangeCodeForSession: mockExchangeCodeForSession,
      verifyOtp: mockVerifyOtp,
      signOut: mockSignOut,
    },
  })),
}));

vi.mock("@/lib/cookie-options", () => ({
  isSecureCookieContext: vi.fn(async () => true),
}));

vi.mock("@/lib/platform-admin", () => ({
  loadCoreUserByAuthId: mockLoadCoreUserByAuthId,
}));

vi.mock("@/i18n/routing", () => ({
  routing: {
    locales: ["en", "ar"],
    defaultLocale: "en",
  },
}));

import { GET } from "../route";

describe("GET /auth/callback platform admin routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects an active clinic_core platform admin to /en/app-owner and sets onboarding_complete=1 when no next param is supplied", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { user: { id: "auth-admin-1" } },
      error: null,
    });
    mockLoadCoreUserByAuthId.mockResolvedValueOnce({
      id: "core-1",
      auth_user_id: "auth-admin-1",
      email: "admin@platform.test",
      full_name: "Owner",
      is_platform_admin: true,
      platform_role: "platform_owner",
      status: "active",
    });

    const response = await GET(
      new Request("https://clinic.example.com/auth/callback?code=abc123"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://clinic.example.com/en/app-owner",
    );
    expect(response.cookies.get("onboarding_complete")?.value).toBe("1");
  });

  it("preserves explicit safe next paths for platform admins", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { user: { id: "auth-admin-1" } },
      error: null,
    });

    const response = await GET(
      new Request(
        "https://clinic.example.com/auth/callback?code=abc123&next=/en/reset-password",
      ),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://clinic.example.com/en/reset-password",
    );
    expect(mockLoadCoreUserByAuthId).not.toHaveBeenCalled();
  });

  it("signs out and redirects inactive or blocked platform admins to /en/sign-in", async () => {
    for (const status of ["inactive", "blocked"] as const) {
      vi.clearAllMocks();
      mockVerifyOtp.mockResolvedValueOnce({
        data: { user: { id: "auth-admin-2" } },
        error: null,
      });
      mockLoadCoreUserByAuthId.mockResolvedValueOnce({
        id: "core-2",
        auth_user_id: "auth-admin-2",
        email: "locked@platform.test",
        full_name: "Locked",
        is_platform_admin: true,
        platform_role: "super_admin",
        status,
      });

      const response = await GET(
        new Request(
          "https://clinic.example.com/auth/callback?token_hash=tok&type=magiclink",
        ),
      );

      expect(mockSignOut).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://clinic.example.com/en/sign-in",
      );
    }
  });

  it("redirects regular non-platform-admin users to / when no next param is supplied", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { user: { id: "auth-regular-1" } },
      error: null,
    });
    mockLoadCoreUserByAuthId.mockResolvedValueOnce({
      id: "core-3",
      auth_user_id: "auth-regular-1",
      email: "doctor@clinic.test",
      full_name: "Doctor",
      is_platform_admin: false,
      platform_role: null,
      status: "active",
    });

    const response = await GET(
      new Request("https://clinic.example.com/auth/callback?code=abc123"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://clinic.example.com/");
  });
});
