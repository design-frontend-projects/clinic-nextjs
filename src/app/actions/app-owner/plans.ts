"use server";

import * as z from "zod";
import { prismaCore } from "@/lib/db/core-prisma";
import { requireAppOwner } from "@/lib/app-owner-auth";
import { revalidatePath, revalidateTag } from "next/cache";
import {
  subscriptionPlanSchema,
  type SubscriptionPlanFormData,
} from "@/types/subscription.types";

const ACTIVE_SUBSCRIPTION_STATUSES = [
  "active",
  "trial",
  "past_due",
  "grace_period",
  "pending_approval",
  "suspended",
] as const;

function normalizePlanCodeBase(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "plan").slice(0, 52);
}

async function resolveUniquePlanCode(
  requestedCode: string | null | undefined,
  planName: string,
): Promise<string> {
  const base = normalizePlanCodeBase(requestedCode?.trim() || planName);
  let candidate = base;
  let suffix = 2;
  while (
    await prismaCore.subscription_plans.findFirst({
      where: { plan_code: candidate },
      select: { id: true },
    })
  ) {
    candidate = `${base.slice(0, 56)}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Fetch all non-deleted subscription plans from `clinic_core`.
 */
export async function getSubscriptionPlans() {
  await requireAppOwner();

  const plans = await prismaCore.subscription_plans.findMany({
    where: { deleted_at: null },
    include: {
      features: true,
      _count: {
        select: {
          tenant_subscriptions: {
            where: { status: { not: "cancelled" } },
          },
        },
      },
    },
    orderBy: { display_order: "asc" },
  });

  return plans.map((plan) => ({
    ...plan,
    price: Number(plan.price),
  }));
}

/**
 * Get a single non-deleted subscription plan by ID from `clinic_core`.
 */
export async function getSubscriptionPlan(id: string) {
  await requireAppOwner();

  const plan = await prismaCore.subscription_plans.findFirst({
    where: { id, deleted_at: null },
    include: { features: true },
  });

  if (!plan) return null;

  return {
    ...plan,
    price: Number(plan.price),
  };
}

/**
 * Create or update a subscription plan in `clinic_core`.
 */
export async function upsertSubscriptionPlan(data: SubscriptionPlanFormData) {
  const admin = await requireAppOwner();

  const parsed = subscriptionPlanSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid plan data" };
  }

  const { id, features, plan_code, ...planData } = parsed.data;

  if (id) {
    const updated = await prismaCore.$transaction(async (tx) => {
      const plan = await tx.subscription_plans.update({
        where: { id },
        data: {
          ...planData,
          ...(plan_code ? { plan_code } : {}),
          updated_by: admin.id,
        },
      });

      await tx.subscription_features.deleteMany({
        where: { plan_id: id },
      });

      if (features.length > 0) {
        await tx.subscription_features.createMany({
          data: features.map((f) => ({
            plan_id: id,
            feature_name: f.feature_name,
            is_enabled: f.is_enabled,
          })),
        });
      }

      return plan;
    });

    revalidatePath("/app-owner/plans");
    revalidatePath("/");
    revalidateTag("public-plans", "max");
    return {
      success: true,
      plan: {
        ...updated,
        price: Number(updated.price),
      },
    };
  }

  const resolvedPlanCode = await resolveUniquePlanCode(plan_code, planData.name);
  const created = await prismaCore.subscription_plans.create({
    data: {
      ...planData,
      plan_code: resolvedPlanCode,
      created_by: admin.id,
      features: {
        create: features.map((f) => ({
          feature_name: f.feature_name,
          is_enabled: f.is_enabled,
        })),
      },
    },
  });

  revalidatePath("/app-owner/plans");
  revalidatePath("/");
  revalidateTag("public-plans", "max");
  return {
    success: true,
    plan: {
      ...created,
      price: Number(created.price),
    },
  };
}

/**
 * Archive a subscription plan in `clinic_core`.
 */
export async function archiveSubscriptionPlan(id: string) {
  const admin = await requireAppOwner();

  await prismaCore.subscription_plans.update({
    where: { id },
    data: {
      status: "archived",
      updated_by: admin.id,
    },
  });

  revalidatePath("/app-owner/plans");
  revalidatePath("/");
  revalidateTag("public-plans", "max");
  return { success: true };
}

/**
 * Soft-delete (remove) a subscription plan when no active/pending/suspended
 * tenant subscriptions reference it.
 */
export async function removeSubscriptionPlan(
  id: string,
): Promise<{ success: true } | { error: string }> {
  const admin = await requireAppOwner();

  const parsedId = z.string().uuid().safeParse(id);
  if (!parsedId.success) {
    return { error: "Invalid subscription plan ID." };
  }

  const existing = await prismaCore.subscription_plans.findFirst({
    where: { id: parsedId.data, deleted_at: null },
    select: { id: true },
  });

  if (!existing) {
    return { error: "Subscription plan not found." };
  }

  const activeSubscribers = await prismaCore.tenant_subscriptions.count({
    where: {
      plan_id: parsedId.data,
      status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] },
    },
  });

  if (activeSubscribers > 0) {
    return {
      error:
        "Cannot remove a subscription plan while tenants are subscribed to it. Reassign those tenants to another plan first.",
    };
  }

  await prismaCore.subscription_plans.update({
    where: { id: parsedId.data },
    data: {
      status: "archived",
      deleted_at: new Date(),
      updated_by: admin.id,
    },
  });

  revalidatePath("/app-owner/plans");
  revalidatePath("/");
  revalidateTag("public-plans", "max");
  return { success: true };
}
