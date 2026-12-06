"use server";

import { prismaCore } from "@/lib/db/core-prisma";
import { evictTenantPrisma } from "@/lib/db/tenant-prisma";
import { requireAppOwner } from "@/lib/app-owner-auth";
import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import {
  createUserAccount,
  rollbackAuthUser,
  sendSetPasswordLink,
} from "@/lib/invitations";
import { checkTenantOwnerEmailInCore } from "@/lib/provisioning/tenant-existence";
import {
  approveTenantRegistration,
  createDirectTenantInCore,
  rejectTenantRegistration,
} from "@/lib/provisioning/registration-service";
import {
  processProvisioningJobById,
  retryFailedProvisioning,
} from "@/lib/provisioning/provisioning-worker";
import { subscriptionWindow } from "@/lib/subscription-provisioning";
import {
  normalizePlatformPaymentStatus,
  tenantSubscriptionSchema,
  type TenantOwnerProfileRecord,
  type TenantSubscriptionData,
  type TenantSubscriptionRecord,
} from "@/types/subscription.types";
import {
  createTenantSchema,
  type CreateTenantFormData,
  type CreateTenantResult,
} from "@/types/tenant-creation.types";
import {
  approveTenantRequestSchema,
  rejectTenantRequestSchema,
  type ApproveTenantRequestData,
  type RejectTenantRequestData,
} from "@/types/tenant-request.types";

function mapCorePaymentStatusToUi(status: string | null | undefined): string {
  return status === "succeeded" ? "paid" : String(status ?? "pending");
}

function formatApprovalActionError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) {
    return fallback;
  }
  const msg = error.message?.trim() ?? "";
  const name = error.name ?? "";

  if (
    name === "PrismaClientValidationError" ||
    /Invalid\s+`prisma\./i.test(msg) ||
    /\bUnknown (argument|field)\b/i.test(msg)
  ) {
    return "Database client schema mismatch detected. Please regenerate Prisma clients and restart the server.";
  }

  if (
    name.startsWith("PrismaClient") ||
    msg.includes("\n") ||
    msg === "{}" ||
    !msg
  ) {
    return fallback;
  }

  return msg;
}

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

async function buildCoreTenantSnapshot(coreTenantId: string): Promise<{
  subscription: TenantSubscriptionRecord | null;
  profile: TenantOwnerProfileRecord;
}> {
  const tenant = await prismaCore.tenants.findUnique({
    where: { id: coreTenantId },
    include: {
      owner: true,
      registration: true,
      subscription: { include: { plan: true } },
    },
  });

  if (!tenant) {
    throw new Error(`Tenant ${coreTenantId} not found in clinic_core.`);
  }

  const sub = tenant.subscription;
  const serializedSub: TenantSubscriptionRecord | null = sub
    ? {
        id: sub.id,
        tenant_id: sub.tenant_id,
        plan_id: sub.plan_id,
        plan: sub.plan
          ? {
              id: sub.plan.id,
              name: sub.plan.name,
              billing_period: String(sub.plan.billing_period),
              price: Number(sub.plan.price),
              currency: sub.plan.currency,
            }
          : null,
        start_date: sub.start_date.toISOString(),
        end_date: sub.end_date?.toISOString() ?? null,
        renewal_date: sub.renewal_date?.toISOString() ?? null,
        activated_at: sub.activated_at?.toISOString() ?? null,
        grace_period_days: Number(sub.grace_period_days ?? 7),
        status: String(sub.status),
        billing_cycle: String(sub.billing_cycle),
        price: Number(sub.price),
        discount:
          sub.discount_amount == null ? null : Number(sub.discount_amount),
        currency: sub.currency,
        payment_status: mapCorePaymentStatusToUi(sub.payment_status),
        payment_reference: sub.payment_reference ?? null,
        notes: sub.notes ?? null,
        created_at: sub.created_at.toISOString(),
        updated_at: sub.updated_at.toISOString(),
      }
    : null;

  const profile: TenantOwnerProfileRecord = {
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

  return { subscription: serializedSub, profile };
}

/**
 * Fetch all tenants from `clinic_core` with their owner, registration
 * (`request_ref`, `schema_name`, `requested_plan`), subscription, and latest
 * provisioning job status.
 */
export async function getTenants() {
  await requireAppOwner();

  return prismaCore.tenants.findMany({
    include: {
      owner: true,
      registration: {
        include: { requested_plan: true },
      },
      subscription: {
        include: { plan: true },
      },
      provisioning_jobs: {
        orderBy: { created_at: "desc" },
        take: 1,
      },
      _count: {
        select: { memberships: true },
      },
    },
    orderBy: { created_at: "desc" },
  });
}

/**
 * Create a fully provisioned tenant (core registry + owner account + isolated
 * tenant schema) in one step, bypassing the public sign-up / onboarding wizard.
 */
export async function createTenant(
  data: CreateTenantFormData,
): Promise<
  | (CreateTenantResult & {
      schemaName?: string;
      provisioningStatus?: string;
      provisioningError?: string;
    })
  | { error: string }
> {
  const admin = await requireAppOwner();
  if (admin.role !== "app_owner") {
    return { error: "Only the platform app-owner can create tenants." };
  }

  const parsed = createTenantSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid tenant data" };
  }
  const input = parsed.data;
  const ownerEmail = input.owner.email.trim().toLowerCase();

  let planId: string | null = null;
  let validSpecialtyIds: string[] = [];
  try {
    const emailCheck = await checkTenantOwnerEmailInCore(ownerEmail, {
      cleanupOrphan: true,
    });
    if (emailCheck.exists) {
      return { error: emailCheck.message };
    }

    const [plan, country, currency] = await Promise.all([
      prismaCore.subscription_plans.findFirst({
        where: { id: input.plan_id, status: "active", deleted_at: null },
        select: { id: true },
      }),
      prismaCore.countries.findFirst({
        where: { id: input.clinic.country_id, is_active: true, deleted_at: null },
        select: { id: true },
      }),
      prismaCore.currencies.findFirst({
        where: { id: input.clinic.currency_id, is_active: true, deleted_at: null },
        select: { id: true },
      }),
    ]);
    if (!plan) {
      return { error: "Selected plan is not available." };
    }
    if (!country) {
      return { error: "Selected country is not available." };
    }
    if (!currency) {
      return { error: "Selected currency is not available." };
    }
    planId = plan.id;

    if (input.specialtyIds.length > 0) {
      validSpecialtyIds = (
        await prismaCore.specialties.findMany({
          where: { id: { in: input.specialtyIds }, is_active: true },
          select: { id: true },
        })
      ).map((s) => s.id);
    }
  } catch (error) {
    console.error("Tenant creation pre-flight checks failed:", error);
    return { error: "Failed to validate the tenant data. Please try again." };
  }

  let authUserId: string;
  let tempPassword: string;
  try {
    const created = await createUserAccount({
      email: ownerEmail,
      metadata: { full_name: input.owner.full_name, role: "owner" },
    });
    authUserId = created.user.id;
    tempPassword = created.tempPassword;
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to create the owner account",
    };
  }

  let createdCore: Awaited<ReturnType<typeof createDirectTenantInCore>>;
  try {
    createdCore = await createDirectTenantInCore({
      authUserId,
      ownerEmail,
      ownerName: input.owner.full_name,
      ownerPhone: input.owner.phone || null,
      clinicName: input.clinic.name,
      registrationNumber: input.clinic.registration_number || null,
      clinicEmail: input.clinic.email || null,
      clinicPhone: input.clinic.phone || null,
      countryId: input.clinic.country_id,
      currencyId: input.clinic.currency_id,
      specialtyId: input.clinic.specialty_id || null,
      planId: planId!,
      branchName: input.branch.name || "Main Branch",
      branchAddress: input.branch.address || null,
      branchPhone: input.branch.phone || null,
      specialtyIds: validSpecialtyIds,
      actorUserId: admin.id,
      actorEmail: admin.email ?? null,
    });
  } catch (error) {
    console.error("Core tenant provisioning failed, rolling back auth user:", error);
    try {
      await rollbackAuthUser(authUserId);
    } catch (rollbackError) {
      console.error(
        `Rollback failed — orphan auth user ${authUserId}:`,
        rollbackError,
      );
    }
    return { error: "Failed to provision the tenant. All changes were rolled back." };
  }

  let provisioningStatus = "queued";
  let provisioningError: string | undefined;
  try {
    const jobResult = await processProvisioningJobById(createdCore.jobId);
    provisioningStatus = jobResult.status ?? (jobResult.claimed ? "completed" : "queued");
    provisioningError = jobResult.error;
  } catch (error) {
    console.error("Immediate schema provisioning failed for direct tenant:", error);
    provisioningStatus = "failed";
    provisioningError =
      error instanceof Error ? error.message : "Schema provisioning failed.";
  }

  const snapshot = await buildCoreTenantSnapshot(createdCore.tenantId);

  let emailSent = true;
  try {
    await sendSetPasswordLink({ email: ownerEmail, locale: await getLocale() });
  } catch (error) {
    console.error("Set-password email failed (tenant already created):", error);
    emailSent = false;
  }

  revalidatePath("/app-owner/tenants");
  revalidatePath("/app-owner");
  return {
    success: true,
    tenantId: createdCore.tenantId,
    tempPassword,
    ownerEmail,
    ownerName: input.owner.full_name,
    emailSent,
    schemaName: createdCore.schemaName,
    provisioningStatus,
    provisioningError,
    subscription: snapshot.subscription!,
    profile: snapshot.profile,
  };
}

/**
 * Suspend a tenant in `clinic_core`, blocking all of its users from accessing
 * the application and evicting any cached tenant Prisma client.
 */
export async function suspendTenant(tenantId: string) {
  const admin = await requireAppOwner();

  const updated = await prismaCore.tenants.update({
    where: { id: tenantId },
    data: { status: "suspended", suspended_at: new Date() },
    select: { id: true, schema_name: true },
  });

  if (updated.schema_name) {
    await evictTenantPrisma(updated.schema_name).catch(() => {});
  }

  await prismaCore.platform_audit_logs.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: admin.id,
      actor_email: admin.email ?? null,
      action: "TENANT_SUSPENDED",
      entity_type: "tenants",
      entity_id: tenantId,
      new_values: { status: "suspended" },
    },
  });

  revalidatePath("/app-owner/tenants");
  revalidatePath("/app-owner");
  return { success: true };
}

/**
 * Reactivate a suspended tenant in `clinic_core`.
 */
export async function activateTenant(tenantId: string) {
  const admin = await requireAppOwner();

  await prismaCore.tenants.update({
    where: { id: tenantId },
    data: { status: "active", activated_at: new Date(), suspended_at: null },
  });

  await prismaCore.platform_audit_logs.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: admin.id,
      actor_email: admin.email ?? null,
      action: "TENANT_ACTIVATED",
      entity_type: "tenants",
      entity_id: tenantId,
      new_values: { status: "active" },
    },
  });

  revalidatePath("/app-owner/tenants");
  revalidatePath("/app-owner");
  return { success: true };
}

/**
 * Block a core user (owner/admin) from accessing the application.
 */
export async function blockUser(userId: string) {
  const admin = await requireAppOwner();

  const user = await prismaCore.users.update({
    where: { id: userId },
    data: { status: "blocked" },
    select: {
      id: true,
      owned_tenants: { select: { id: true }, take: 1 },
    },
  });

  const tenantId = user.owned_tenants[0]?.id ?? null;
  await prismaCore.platform_audit_logs.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: admin.id,
      actor_email: admin.email ?? null,
      action: "USER_BLOCKED",
      entity_type: "users",
      entity_id: user.id,
      new_values: { status: "blocked" },
    },
  });

  revalidatePath("/app-owner/tenants");
  return { success: true };
}

/**
 * Unblock a previously blocked core user.
 */
export async function unblockUser(userId: string) {
  const admin = await requireAppOwner();

  const user = await prismaCore.users.update({
    where: { id: userId },
    data: { status: "active" },
    select: {
      id: true,
      owned_tenants: { select: { id: true }, take: 1 },
    },
  });

  const tenantId = user.owned_tenants[0]?.id ?? null;
  await prismaCore.platform_audit_logs.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: admin.id,
      actor_email: admin.email ?? null,
      action: "USER_UNBLOCKED",
      entity_type: "users",
      entity_id: user.id,
      new_values: { status: "active" },
    },
  });

  revalidatePath("/app-owner/tenants");
  return { success: true };
}

/**
 * Email a core user a set-password / recovery link via Supabase.
 */
export async function emailUser(userId: string) {
  await requireAppOwner();

  const user = await prismaCore.users.findUnique({
    where: { id: userId },
    select: { email: true },
  });

  if (!user?.email) {
    return { error: "This user has no email address on file." };
  }

  try {
    await sendSetPasswordLink({ email: user.email });
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Failed to send email.",
    };
  }

  return { success: true };
}

/**
 * Assign or change a tenant's subscription plan inside `clinic_core`.
 */
export async function assignTenantPlan(data: TenantSubscriptionData) {
  const admin = await requireAppOwner();

  const parsed = tenantSubscriptionSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid subscription data" };
  }
  const input = parsed.data;

  const coreTenantId = await resolveCoreTenantId(input.tenant_id);
  if (!coreTenantId) {
    return {
      error: "Tenant must exist in clinic_core before assigning a subscription.",
    };
  }

  const existing = await prismaCore.tenant_subscriptions.findUnique({
    where: { tenant_id: coreTenantId },
  });

  const now = new Date();
  const startDate = input.start_date
    ? new Date(input.start_date)
    : existing?.start_date ?? now;
  const computedEndDate =
    input.billing_cycle === "lifetime"
      ? null
      : input.end_date
        ? new Date(input.end_date)
        : existing?.end_date && !input.start_date
          ? existing.end_date
          : subscriptionWindow(input.billing_cycle, startDate).endDate;

  if (
    Number.isNaN(startDate.getTime()) ||
    (computedEndDate && Number.isNaN(computedEndDate.getTime()))
  ) {
    return { error: "Invalid subscription start or end date." };
  }
  if (computedEndDate && computedEndDate.getTime() < startDate.getTime()) {
    return { error: "End date must be on or after the start date." };
  }

  const nextPaymentStatus = input.payment_status
    ? normalizePlatformPaymentStatus(input.payment_status)
    : existing?.payment_status ?? "pending";
  const nextPaymentRef =
    input.payment_reference !== undefined
      ? input.payment_reference || null
      : existing?.payment_reference ?? null;
  const nextGraceDays =
    input.grace_period_days ?? existing?.grace_period_days ?? 7;

  await prismaCore.$transaction(async (tx) => {
    const subscription = existing
      ? await tx.tenant_subscriptions.update({
          where: { tenant_id: coreTenantId },
          data: {
            plan_id: input.plan_id,
            status: input.status,
            start_date: startDate,
            end_date: computedEndDate,
            renewal_date: computedEndDate,
            activated_at: existing.activated_at ?? now,
            grace_period_days: nextGraceDays,
            price: input.price,
            discount_amount: input.discount ?? null,
            currency: input.currency,
            billing_cycle: input.billing_cycle,
            payment_status: nextPaymentStatus,
            payment_reference: nextPaymentRef,
            notes: input.notes ?? null,
            updated_by: admin.id,
          },
        })
      : await tx.tenant_subscriptions.create({
          data: {
            tenant_id: coreTenantId,
            plan_id: input.plan_id,
            status: input.status,
            start_date: startDate,
            end_date: computedEndDate,
            renewal_date: computedEndDate,
            activated_at: now,
            grace_period_days: nextGraceDays,
            price: input.price,
            discount_amount: input.discount ?? null,
            currency: input.currency,
            billing_cycle: input.billing_cycle,
            payment_status: nextPaymentStatus,
            payment_reference: nextPaymentRef,
            notes: input.notes ?? null,
            created_by: admin.id,
          },
        });

    await tx.tenants.update({
      where: { id: coreTenantId },
      data: { subscription_status: input.status },
    });

    const transitionedToPaid =
      nextPaymentStatus === "succeeded" &&
      (!existing ||
        existing.payment_status !== "succeeded" ||
        (Boolean(input.payment_reference) &&
          input.payment_reference !== existing.payment_reference));

    if (transitionedToPaid) {
      const paidAmount = Math.max(
        0,
        Number(input.price) - Number(input.discount ?? 0),
      );
      if (paidAmount > 0) {
        await tx.billing_payments.create({
          data: {
            tenant_id: coreTenantId,
            subscription_id: subscription.id,
            amount: paidAmount,
            currency: input.currency,
            status: "succeeded",
            transaction_ref: nextPaymentRef,
            paid_at: now,
            reconciled_at: now,
            reconciled_by: admin.id,
            notes: input.notes ?? null,
          },
        });
      }
    }

    await tx.tenant_subscription_history.create({
      data: {
        tenant_subscription_id: subscription.id,
        action: existing ? "UPDATED" : "CREATED",
        new_data: {
          plan_id: input.plan_id,
          status: input.status,
          payment_status: nextPaymentStatus,
          start_date: startDate.toISOString(),
          end_date: computedEndDate?.toISOString() ?? null,
        },
        changed_by: admin.id,
      },
    });
  });

  const snapshot = await buildCoreTenantSnapshot(coreTenantId);

  revalidatePath("/app-owner/tenants");
  revalidatePath("/app-owner");
  return {
    success: true as const,
    subscription: snapshot.subscription,
    profile: snapshot.profile,
  };
}

/**
 * Approve a `pending_approval` (or previously `rejected`) tenant request inside
 * `clinic_core`: locks a unique generated `schema_name` on both `tenants` and
 * `tenant_registrations`, configures subscription/payment, and immediately
 * executes the versioned schema provisioning & seeding job.
 */
export async function approveTenantRequest(
  data: ApproveTenantRequestData,
): Promise<
  | {
      success: true;
      schemaName: string;
      provisioningStatus: string;
      provisioningError?: string;
      subscription: TenantSubscriptionRecord | null;
      profile: TenantOwnerProfileRecord;
    }
  | { error: string }
> {
  const admin = await requireAppOwner();
  if (admin.role !== "app_owner") {
    return { error: "Only the platform app-owner can approve tenant requests." };
  }

  const parsed = approveTenantRequestSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid approval data" };
  }
  const input = parsed.data;

  const startDate = new Date(input.startDate);
  if (Number.isNaN(startDate.getTime())) {
    return { error: "Invalid start date." };
  }

  const endDate =
    input.billingCycle === "lifetime"
      ? null
      : input.endDate
        ? new Date(input.endDate)
        : subscriptionWindow(input.billingCycle, startDate).endDate;

  if (endDate && Number.isNaN(endDate.getTime())) {
    return { error: "Invalid end date." };
  }
  if (endDate && endDate.getTime() < startDate.getTime()) {
    return { error: "End date must be on or after the start date." };
  }

  const corePaymentStatus =
    normalizePlatformPaymentStatus(input.paymentStatus) === "succeeded"
      ? "succeeded"
      : "pending";

  let approved: Awaited<ReturnType<typeof approveTenantRegistration>>;
  try {
    approved = await approveTenantRegistration({
      tenantId: input.tenantId,
      actorUserId: admin.id,
      actorEmail: admin.email ?? null,
      planId: input.planId,
      billingCycle: input.billingCycle,
      price: input.price,
      discount: input.discount ?? null,
      currency: input.currency,
      startDate,
      endDate,
      startAsTrial: input.clinicStatus === "trial",
      paymentStatus: corePaymentStatus,
      paymentReference: input.paymentReference || null,
      gracePeriodDays: input.gracePeriodDays,
      notes: input.notes || null,
    });
  } catch (error) {
    console.error("approveTenantRequest failed:", error);
    return {
      error: formatApprovalActionError(
        error,
        "Failed to approve tenant request.",
      ),
    };
  }

  let provisioningStatus = "queued";
  let provisioningError: string | undefined;
  try {
    const jobResult = await processProvisioningJobById(approved.jobId);
    provisioningStatus =
      jobResult.status ?? (jobResult.claimed ? "completed" : "queued");
    provisioningError = jobResult.error;
  } catch (error) {
    console.error("Immediate schema provisioning failed:", error);
    provisioningStatus = "failed";
    provisioningError =
      error instanceof Error ? error.message : "Schema provisioning failed.";
  }

  const snapshot = await buildCoreTenantSnapshot(approved.tenantId);

  revalidatePath("/app-owner/tenants");
  revalidatePath("/app-owner");
  return {
    success: true,
    schemaName: approved.schemaName,
    provisioningStatus,
    provisioningError,
    subscription: snapshot.subscription,
    profile: snapshot.profile,
  };
}

/**
 * Retry failed (or queued) schema provisioning for an approved tenant.
 */
export async function retryTenantProvisioning(
  tenantId: string,
): Promise<{ success: true; schemaName: string } | { error: string }> {
  const admin = await requireAppOwner();
  if (admin.role !== "app_owner") {
    return {
      error: "Only the platform app-owner can retry tenant provisioning.",
    };
  }

  try {
    const tenant = await prismaCore.tenants.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        schema_name: true,
        provisioning_status: true,
        provisioning_jobs: {
          where: { status: "queued" },
          orderBy: { created_at: "asc" },
          take: 1,
          select: { id: true },
        },
      },
    });
    if (!tenant) {
      return { error: "Tenant not found." };
    }

    let jobId = tenant.provisioning_jobs[0]?.id;
    let schemaName = tenant.schema_name ?? "";
    if (!jobId) {
      const enqueued = await retryFailedProvisioning(tenantId, admin.id);
      jobId = enqueued.job.id;
      schemaName = enqueued.job.schema_name;
    }

    const result = await processProvisioningJobById(jobId);
    revalidatePath("/app-owner/tenants");
    revalidatePath("/app-owner");

    if (result.claimed && result.status !== "completed") {
      return {
        error:
          result.error ||
          "Provisioning did not complete. Check the error log and try again.",
      };
    }

    return { success: true, schemaName };
  } catch (error) {
    console.error("retryTenantProvisioning failed:", error);
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to retry tenant provisioning.",
    };
  }
}

/**
 * Reject a `pending_approval` tenant request inside `clinic_core`.
 */
export async function rejectTenantRequest(
  data: RejectTenantRequestData,
): Promise<
  | {
      success: true;
      subscription: TenantSubscriptionRecord | null;
      profile: TenantOwnerProfileRecord | null;
    }
  | { error: string }
> {
  const admin = await requireAppOwner();
  if (admin.role !== "app_owner") {
    return { error: "Only the platform app-owner can reject tenant requests." };
  }

  const parsed = rejectTenantRequestSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid rejection data" };
  }
  const input = parsed.data;

  try {
    await rejectTenantRegistration({
      tenantId: input.tenantId,
      actorUserId: admin.id,
      actorEmail: admin.email ?? null,
      reason:
        input.reason?.trim() || "Declined by platform administrator.",
    });
  } catch (error) {
    console.error("rejectTenantRequest failed:", error);
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to reject tenant request.",
    };
  }

  const snapshot = await buildCoreTenantSnapshot(input.tenantId);

  revalidatePath("/app-owner/tenants");
  revalidatePath("/app-owner");
  return {
    success: true,
    subscription: snapshot.subscription,
    profile: snapshot.profile,
  };
}
