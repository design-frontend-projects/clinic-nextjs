"use server";

import { prismaCore } from "@/lib/db/core-prisma";
import { requireAppOwner } from "@/lib/app-owner-auth";
import { revalidatePath } from "next/cache";
import {
  normalizePlatformPaymentStatus,
  tenantSubscriptionUpsertSchema,
  type TenantOwnerProfileRecord,
  type TenantSubscriptionRecord,
  type TenantSubscriptionUpsertData,
} from "@/types/subscription.types";

async function resolveCoreTenantId(tenantOrOwnerAuthId: string): Promise<string | null> {
  const directTenant = await prismaCore.tenants.findUnique({
    where: { id: tenantOrOwnerAuthId },
    select: { id: true },
  });
  if (directTenant) return directTenant.id;

  const ownerUser = await prismaCore.users.findUnique({
    where: { auth_user_id: tenantOrOwnerAuthId },
    select: {
      owned_tenants: {
        select: { id: true },
        orderBy: { created_at: "asc" },
        take: 1,
      },
    },
  });
  return ownerUser?.owned_tenants[0]?.id ?? null;
}

/**
 * Fetch all tenant subscriptions from `clinic_core`.
 */
export async function getTenantSubscriptions() {
  await requireAppOwner();

  const subs = await prismaCore.tenant_subscriptions.findMany({
    include: {
      tenant: {
        include: { owner: true },
      },
      plan: true,
    },
    orderBy: { created_at: "desc" },
  });

  return subs.map((sub) => ({
    ...sub,
    price: Number(sub.price),
    discount: sub.discount_amount == null ? null : Number(sub.discount_amount),
    payment_status:
      sub.payment_status === "succeeded" ? "paid" : String(sub.payment_status),
  }));
}

/**
 * Assign or update a subscription for a tenant in `clinic_core`.
 */
export async function upsertTenantSubscription(data: TenantSubscriptionUpsertData) {
  const admin = await requireAppOwner();

  const parsed = tenantSubscriptionUpsertSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid subscription data" };
  }
  const {
    tenant_id,
    plan_id,
    status,
    start_date,
    end_date,
    price,
    discount,
    billing_cycle,
    payment_status,
    payment_reference,
    notes,
  } = parsed.data;

  const coreTenantId = await resolveCoreTenantId(tenant_id);
  if (!coreTenantId) {
    throw new Error("Tenant must exist in clinic_core before assigning a subscription.");
  }

  const normalizedPaymentStatus = normalizePlatformPaymentStatus(payment_status);
  const now = new Date();

  const existingSub = await prismaCore.tenant_subscriptions.findUnique({
    where: { tenant_id: coreTenantId },
  });

  const subscription = await prismaCore.$transaction(async (tx) => {
    const saved = existingSub
      ? await tx.tenant_subscriptions.update({
          where: { tenant_id: coreTenantId },
          data: {
            plan_id,
            status,
            start_date: new Date(start_date),
            end_date: end_date ? new Date(end_date) : null,
            renewal_date: end_date ? new Date(end_date) : null,
            price,
            discount_amount: discount ?? null,
            billing_cycle,
            payment_status: normalizedPaymentStatus,
            payment_reference: payment_reference ?? null,
            notes: notes ?? null,
            updated_by: admin.id,
          },
          include: { plan: true },
        })
      : await tx.tenant_subscriptions.create({
          data: {
            tenant_id: coreTenantId,
            plan_id,
            status,
            start_date: new Date(start_date),
            end_date: end_date ? new Date(end_date) : null,
            renewal_date: end_date ? new Date(end_date) : null,
            activated_at: now,
            price,
            discount_amount: discount ?? null,
            billing_cycle,
            payment_status: normalizedPaymentStatus,
            payment_reference: payment_reference ?? null,
            notes: notes ?? null,
            created_by: admin.id,
          },
          include: { plan: true },
        });

    await tx.tenants.update({
      where: { id: coreTenantId },
      data: { subscription_status: status },
    });

    await tx.tenant_subscription_history.create({
      data: {
        tenant_subscription_id: saved.id,
        action: existingSub ? "UPDATED" : "CREATED",
        previous_data: existingSub
          ? {
              plan_id: existingSub.plan_id,
              status: existingSub.status,
              payment_status: existingSub.payment_status,
            }
          : undefined,
        new_data: {
          plan_id: saved.plan_id,
          status: saved.status,
          payment_status: saved.payment_status,
        },
        changed_by: admin.id,
      },
    });

    if (normalizedPaymentStatus === "succeeded") {
      const paidAmount = Math.max(0, Number(price) - Number(discount ?? 0));
      if (paidAmount > 0) {
        await tx.billing_payments.create({
          data: {
            tenant_id: coreTenantId,
            subscription_id: saved.id,
            amount: paidAmount,
            currency: saved.currency,
            status: "succeeded",
            transaction_ref: payment_reference ?? null,
            paid_at: now,
            reconciled_at: now,
            reconciled_by: admin.id,
            notes: notes ?? null,
          },
        });
      }
    }

    return saved;
  });

  const tenant = await prismaCore.tenants.findUnique({
    where: { id: coreTenantId },
    include: { owner: true, registration: true },
  });
  if (!tenant) {
    throw new Error("Tenant not found after updating subscription.");
  }

  const serializedSub: TenantSubscriptionRecord = {
    id: subscription.id,
    tenant_id: subscription.tenant_id,
    plan_id: subscription.plan_id,
    plan: subscription.plan
      ? {
          id: subscription.plan.id,
          name: subscription.plan.name,
          billing_period: String(subscription.plan.billing_period),
          price: Number(subscription.plan.price),
          currency: subscription.plan.currency,
        }
      : null,
    start_date: subscription.start_date.toISOString(),
    end_date: subscription.end_date?.toISOString() ?? null,
    renewal_date: subscription.renewal_date?.toISOString() ?? null,
    activated_at: subscription.activated_at?.toISOString() ?? null,
    grace_period_days: Number(subscription.grace_period_days ?? 7),
    status: String(subscription.status),
    billing_cycle: String(subscription.billing_cycle),
    price: Number(subscription.price),
    discount:
      subscription.discount_amount == null
        ? null
        : Number(subscription.discount_amount),
    currency: subscription.currency,
    payment_status:
      subscription.payment_status === "succeeded"
        ? "paid"
        : String(subscription.payment_status),
    payment_reference: subscription.payment_reference ?? null,
    notes: subscription.notes ?? null,
    created_at: subscription.created_at.toISOString(),
    updated_at: subscription.updated_at.toISOString(),
  };

  const serializedProfile: TenantOwnerProfileRecord = {
    id: tenant.owner.id,
    auth_user_id: tenant.owner.auth_user_id,
    tenant_id: tenant.id,
    clinic_id: tenant.id,
    branch_id: null,
    full_name: tenant.owner.full_name ?? null,
    email: tenant.owner.email ?? null,
    phone: tenant.owner.phone ?? null,
    specialty: null,
    role: "owner",
    is_owner: true,
    status: String(tenant.owner.status),
    is_profile_completed: tenant.status === "active",
    created_at: tenant.owner.created_at.toISOString(),
  };

  revalidatePath("/app-owner/tenants");
  revalidatePath(`/app-owner/tenants/${tenant_id}`);
  return {
    success: true as const,
    subscription: serializedSub,
    profile: serializedProfile,
  };
}
