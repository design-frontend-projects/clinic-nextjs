import { beforeEach, describe, expect, it, vi } from "vitest";

const PLAN_ID = "66666666-6666-4666-8666-666666666666";
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";

const { mockRequireAppOwner, mockRevalidatePath, mockRevalidateTag, prismaCoreMock } =
  vi.hoisted(() => {
    const tx = {
      subscription_plans: {
        update: vi.fn(),
      },
      subscription_features: {
        deleteMany: vi.fn(),
        createMany: vi.fn(),
      },
    };
    return {
      mockRequireAppOwner: vi.fn(),
      mockRevalidatePath: vi.fn(),
      mockRevalidateTag: vi.fn(),
      prismaCoreMock: {
        subscription_plans: {
          findFirst: vi.fn(),
          create: vi.fn(),
          update: vi.fn(),
        },
        tenant_subscriptions: {
          count: vi.fn(),
        },
        $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
          fn(tx),
        ),
        _tx: tx,
      },
    };
  });

vi.mock("@/lib/app-owner-auth", () => ({
  requireAppOwner: mockRequireAppOwner,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
  revalidateTag: mockRevalidateTag,
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: prismaCoreMock,
}));

import {
  removeSubscriptionPlan,
  upsertSubscriptionPlan,
} from "../app-owner/plans";

describe("removeSubscriptionPlan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAppOwner.mockResolvedValue({
      id: ADMIN_ID,
      role: "app_owner",
    });
  });

  it("soft-deletes and archives an unused plan and revalidates plans + landing", async () => {
    prismaCoreMock.subscription_plans.findFirst.mockResolvedValueOnce({
      id: PLAN_ID,
    });
    prismaCoreMock.tenant_subscriptions.count.mockResolvedValueOnce(0);
    prismaCoreMock.subscription_plans.update.mockResolvedValueOnce({
      id: PLAN_ID,
      status: "archived",
    });

    const result = await removeSubscriptionPlan(PLAN_ID);
    expect(result).toEqual({ success: true });
    expect(prismaCoreMock.subscription_plans.update).toHaveBeenCalledWith({
      where: { id: PLAN_ID },
      data: {
        status: "archived",
        deleted_at: expect.any(Date),
        updated_by: ADMIN_ID,
      },
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/app-owner/plans");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/");
    expect(mockRevalidateTag).toHaveBeenCalledWith("public-plans", "max");
  });

  it("blocks removal when active/trial/pending/suspended tenants subscribe to the plan", async () => {
    prismaCoreMock.subscription_plans.findFirst.mockResolvedValueOnce({
      id: PLAN_ID,
    });
    prismaCoreMock.tenant_subscriptions.count.mockResolvedValueOnce(2);

    const result = await removeSubscriptionPlan(PLAN_ID);
    expect(result).toEqual({
      error:
        "Cannot remove a subscription plan while tenants are subscribed to it. Reassign those tenants to another plan first.",
    });
    expect(prismaCoreMock.subscription_plans.update).not.toHaveBeenCalled();
  });

  it("returns an error for invalid UUIDs or missing plans", async () => {
    const invalid = await removeSubscriptionPlan("not-a-uuid");
    expect(invalid).toEqual({ error: "Invalid subscription plan ID." });

    prismaCoreMock.subscription_plans.findFirst.mockResolvedValueOnce(null);
    const missing = await removeSubscriptionPlan(PLAN_ID);
    expect(missing).toEqual({ error: "Subscription plan not found." });
    expect(prismaCoreMock.subscription_plans.update).not.toHaveBeenCalled();
  });
});

describe("upsertSubscriptionPlan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAppOwner.mockResolvedValue({
      id: ADMIN_ID,
      role: "app_owner",
    });
  });

  it("auto-generates a unique plan_code on create when omitted", async () => {
    prismaCoreMock.subscription_plans.findFirst
      .mockResolvedValueOnce({ id: "existing-id" })
      .mockResolvedValueOnce(null);
    prismaCoreMock.subscription_plans.create.mockResolvedValueOnce({
      id: PLAN_ID,
      plan_code: "pro_clinic_2",
      name: "Pro Clinic",
      price: 99,
      billing_period: "monthly",
    });

    const result = await upsertSubscriptionPlan({
      name: "Pro Clinic",
      billing_period: "monthly",
      price: 99,
      currency: "USD",
      trial_days: 14,
      default_grace_days: 7,
      is_public: true,
      status: "active",
      display_order: 1,
      features: [{ feature_name: "Multi-Branch", is_enabled: true }],
    });

    expect(result).toMatchObject({
      success: true,
      plan: { id: PLAN_ID, plan_code: "pro_clinic_2", price: 99 },
    });
    expect(prismaCoreMock.subscription_plans.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan_code: "pro_clinic_2",
          is_public: true,
          default_grace_days: 7,
          created_by: ADMIN_ID,
        }),
      }),
    );
  });
});
