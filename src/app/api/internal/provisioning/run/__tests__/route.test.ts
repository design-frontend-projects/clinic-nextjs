import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetSupabaseSession, mockFindUniqueUser, mockDrainQueue } =
  vi.hoisted(() => ({
    mockGetSupabaseSession: vi.fn(),
    mockFindUniqueUser: vi.fn(),
    mockDrainQueue: vi.fn(),
  }));

vi.mock("@/lib/auth", () => ({
  getSupabaseSession: (...args: unknown[]) => mockGetSupabaseSession(...args),
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    users: {
      findUnique: (...args: unknown[]) => mockFindUniqueUser(...args),
    },
  },
}));

vi.mock("@/lib/provisioning/provisioning-worker", () => ({
  drainProvisioningQueue: (...args: unknown[]) => mockDrainQueue(...args),
}));

import { POST } from "../route";

function makeRequest(options: {
  authorization?: string;
  body?: string;
} = {}): NextRequest {
  const headers = new Headers();
  if (options.authorization) {
    headers.set("authorization", options.authorization);
  }
  const bodyText = options.body ?? "";
  return {
    headers,
    text: async () => bodyText,
  } as unknown as NextRequest;
}

describe("POST /api/internal/provisioning/run", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.PROVISIONING_WORKER_SECRET;
    delete process.env.CRON_SECRET;
    mockDrainQueue.mockResolvedValue({
      processed: 1,
      completed: 1,
      requeued: 0,
      failed: 0,
      jobs: [],
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("returns 401 when unauthenticated and no worker secret matches", async () => {
    mockGetSupabaseSession.mockResolvedValueOnce(null);

    const res = await POST(makeRequest());
    expect(res.status).toBe(401);
    expect(mockDrainQueue).not.toHaveBeenCalled();
  });

  it("returns 403 when authenticated user is not an active platform admin", async () => {
    mockGetSupabaseSession.mockResolvedValueOnce({
      user: { id: "11111111-1111-4111-8111-111111111111" },
    });
    mockFindUniqueUser.mockResolvedValueOnce({
      is_platform_admin: false,
      status: "active",
    });

    const res = await POST(makeRequest());
    expect(res.status).toBe(403);
    expect(mockDrainQueue).not.toHaveBeenCalled();
  });

  it("returns 200 and drains queue when valid Bearer worker secret is presented", async () => {
    process.env.PROVISIONING_WORKER_SECRET = "super-secret-worker-token";

    const res = await POST(
      makeRequest({
        authorization: "Bearer super-secret-worker-token",
        body: JSON.stringify({ maxJobs: 5 }),
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.completed).toBe(1);
    expect(mockDrainQueue).toHaveBeenCalledWith({ maxJobs: 5 });
    expect(mockGetSupabaseSession).not.toHaveBeenCalled();
  });

  it("returns 200 when authenticated as active platform admin", async () => {
    mockGetSupabaseSession.mockResolvedValueOnce({
      user: { id: "11111111-1111-4111-8111-111111111111" },
    });
    mockFindUniqueUser.mockResolvedValueOnce({
      is_platform_admin: true,
      status: "active",
    });

    const res = await POST(makeRequest());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.processed).toBe(1);
    expect(mockDrainQueue).toHaveBeenCalledWith({ maxJobs: undefined });
  });
});
