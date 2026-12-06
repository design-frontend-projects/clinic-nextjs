import { randomUUID } from "crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma-core";
import { prismaCore } from "@/lib/db/core-prisma";
import {
  assertValidTenantSchemaName,
  normalizeTenantBaseSlug,
} from "@/lib/db/schema-guard";
import { getLatestTenantMigrationVersion } from "@/lib/provisioning/migration-manifest";
import { subscriptionWindow } from "@/lib/subscription-provisioning";
import { formatRequestRef } from "@/lib/tenant-access";
import type {
  TenantOwnerProfileRecord,
  TenantSubscriptionRecord,
} from "@/types/subscription.types";

export const submitTenantRegistrationSchema = z.object({
  authUserId: z.string().uuid(),
  ownerEmail: z.string().trim().email(),
  ownerName: z.string().trim().min(2).max(160),
  ownerPhone: z.string().trim().max(40).optional().nullable(),
  clinicName: z.string().trim().min(2).max(160),
  registrationNumber: z.string().trim().max(80).optional().nullable(),
  clinicEmail: z.string().trim().email().optional().nullable(),
  clinicPhone: z.string().trim().max(40).optional().nullable(),
  countryId: z.string().uuid(),
  currencyId: z.string().uuid(),
  address: z.string().trim().max(500).optional().nullable(),
  requestedPlanId: z.string().uuid(),
  specialtyId: z.string().uuid().optional().nullable(),
  businessInfo: z.record(z.string(), z.unknown()).optional(),
});

export type SubmitTenantRegistrationInput = z.infer<
  typeof submitTenantRegistrationSchema
>;

export const requestAdditionalInfoSchema = z.object({
  tenantId: z.string().uuid(),
  actorUserId: z.string().uuid().optional().nullable(),
  actorEmail: z.string().trim().email().optional().nullable(),
  message: z.string().trim().min(3).max(2000),
});

export type RequestAdditionalInfoInput = z.infer<
  typeof requestAdditionalInfoSchema
>;

export const rejectRegistrationSchema = z.object({
  tenantId: z.string().uuid(),
  actorUserId: z.string().uuid().optional().nullable(),
  actorEmail: z.string().trim().email().optional().nullable(),
  reason: z.string().trim().min(3).max(2000),
});

export type RejectRegistrationInput = z.infer<typeof rejectRegistrationSchema>;

export const approveRegistrationSchema = z.object({
  tenantId: z.string().uuid(),
  actorUserId: z.string().uuid().optional().nullable(),
  actorEmail: z.string().trim().email().optional().nullable(),
  planId: z.string().uuid().optional(),
  billingCycle: z
    .enum(["monthly", "quarterly", "semi_annual", "annual", "lifetime"])
    .optional(),
  price: z.number().min(0).optional(),
  discount: z.number().min(0).optional().nullable(),
  currency: z.string().trim().min(1).max(8).optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional().nullable(),
  startAsTrial: z.boolean().optional(),
  paymentStatus: z.enum(["pending", "succeeded"]).optional(),
  paymentReference: z.string().trim().max(255).optional().nullable(),
  gracePeriodDays: z.number().int().min(0).max(90).optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export type ApproveRegistrationInput = z.infer<
  typeof approveRegistrationSchema
>;

export const createDirectTenantSchema = z.object({
  authUserId: z.string().uuid(),
  ownerEmail: z.string().trim().email(),
  ownerName: z.string().trim().min(2).max(160),
  ownerPhone: z.string().trim().max(40).optional().nullable(),
  clinicName: z.string().trim().min(2).max(160),
  registrationNumber: z.string().trim().max(80).optional().nullable(),
  clinicEmail: z.string().trim().email().optional().nullable(),
  clinicPhone: z.string().trim().max(40).optional().nullable(),
  countryId: z.string().uuid(),
  currencyId: z.string().uuid(),
  specialtyId: z.string().uuid().optional().nullable(),
  planId: z.string().uuid(),
  branchName: z.string().trim().max(160).optional().nullable(),
  branchAddress: z.string().trim().max(500).optional().nullable(),
  branchPhone: z.string().trim().max(40).optional().nullable(),
  specialtyIds: z.array(z.string().uuid()).default([]),
  actorUserId: z.string().uuid().optional().nullable(),
  actorEmail: z.string().trim().email().optional().nullable(),
});

export type CreateDirectTenantInput = z.infer<typeof createDirectTenantSchema>;

export interface CreateDirectTenantResult {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly requestRef: string;
  readonly schemaName: string;
  readonly subscriptionId: string;
  readonly jobId: string;
  readonly coreUserId: string;
}

export interface SubmitTenantRegistrationResult {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly requestRef: string;
  readonly slug: string;
  readonly status: "pending_approval";
  readonly subscription: TenantSubscriptionRecord;
  readonly profile: TenantOwnerProfileRecord;
}

export interface ApproveRegistrationResult {
  readonly tenantId: string;
  readonly tenantCode: string;
  readonly schemaName: string;
  readonly subscriptionId: string;
  readonly jobId: string;
  readonly deduplicatedJob: boolean;
}

/**
 * Step 1 of SaaS Onboarding: create an unprovisioned tenant registration in
 * `clinic_core` with `status = pending_approval` and `schema_name = null`,
 * record audit + onboarding history, and notify active platform administrators.
 */
export async function submitTenantRegistration(
  rawInput: SubmitTenantRegistrationInput,
): Promise<SubmitTenantRegistrationResult> {
  const input = submitTenantRegistrationSchema.parse(rawInput);
  const normalizedEmail = input.ownerEmail.toLowerCase();

  const [plan, specialty, country, currency] = await Promise.all([
    prismaCore.subscription_plans.findFirst({
      where: {
        id: input.requestedPlanId,
        status: "active",
        is_public: true,
        deleted_at: null,
      },
      select: {
        id: true,
        name: true,
        billing_period: true,
        price: true,
        currency: true,
        default_grace_days: true,
      },
    }),
    input.specialtyId
      ? prismaCore.specialties.findFirst({
          where: { id: input.specialtyId, is_active: true },
          select: { id: true, name: true },
        })
      : Promise.resolve(null),
    prismaCore.countries.findFirst({
      where: { id: input.countryId, is_active: true, deleted_at: null },
      select: { id: true },
    }),
    prismaCore.currencies.findFirst({
      where: { id: input.currencyId, is_active: true, deleted_at: null },
      select: { id: true },
    }),
  ]);
  if (!plan) {
    throw new Error("Requested subscription plan is not available.");
  }
  if (input.specialtyId && !specialty) {
    throw new Error("Selected clinic specialty is not available.");
  }
  if (!country) {
    throw new Error("Selected country is not available.");
  }
  if (!currency) {
    throw new Error("Selected currency is not available.");
  }

  return prismaCore.$transaction(async (tx) => {
    const now = new Date();
    const coreUser = await tx.users.upsert({
      where: { auth_user_id: input.authUserId },
      update: {
        email: normalizedEmail,
        full_name: input.ownerName,
        phone: input.ownerPhone ?? undefined,
      },
      create: {
        auth_user_id: input.authUserId,
        email: normalizedEmail,
        full_name: input.ownerName,
        phone: input.ownerPhone ?? null,
        status: "active",
      },
      select: {
        id: true,
        auth_user_id: true,
        email: true,
        full_name: true,
        phone: true,
        created_at: true,
      },
    });

    const codeRows = await tx.$queryRaw<Array<{ code: string }>>`
      SELECT clinic_core.next_tenant_code() AS code
    `;
    const refRows = await tx.$queryRaw<Array<{ nextval: bigint | number }>>`
      SELECT nextval('clinic_core.tenant_request_ref_seq') AS nextval
    `;
    const tenantCode = codeRows[0]?.code;
    const seqValue = refRows[0]?.nextval;
    if (!tenantCode || seqValue === undefined || seqValue === null) {
      throw new Error("Failed to allocate tenant code or request reference.");
    }
    const requestRef = formatRequestRef(seqValue, now.getUTCFullYear());

    const baseSlug = normalizeTenantBaseSlug(input.clinicName);
    const existingSlug = await tx.tenants.findFirst({
      where: { slug: baseSlug },
      select: { id: true },
    });
    const codeSuffix = tenantCode.toLowerCase().replace(/[^a-z0-9]/g, "");
    const slug = existingSlug
      ? `${baseSlug.slice(0, 63 - codeSuffix.length - 1)}_${codeSuffix}`
      : baseSlug;

    const businessInfoJson = input.businessInfo
      ? (input.businessInfo as Prisma.InputJsonValue)
      : undefined;

    const tenant = await tx.tenants.create({
      data: {
        tenant_code: tenantCode,
        slug,
        tenant_name: input.clinicName,
        owner_user_id: coreUser.id,
        schema_name: null,
        status: "pending_approval",
        approval_status: "pending",
        provisioning_status: "not_started",
        subscription_status: "pending_approval",
        contact_email: input.clinicEmail || normalizedEmail,
        contact_phone: input.clinicPhone || input.ownerPhone || null,
        country_id: country.id,
        default_currency_id: currency.id,
        address: input.address ?? null,
        business_info: businessInfoJson,
        created_by: coreUser.id,
      },
      select: { id: true, tenant_code: true, slug: true },
    });

    await tx.tenant_registrations.create({
      data: {
        tenant_id: tenant.id,
        request_ref: requestRef,
        requested_plan_id: plan.id,
        specialty_id: input.specialtyId ?? null,
        applicant_name: input.ownerName,
        applicant_email: normalizedEmail,
        applicant_phone: input.ownerPhone ?? null,
        clinic_name: input.clinicName,
        registration_number: input.registrationNumber ?? null,
        country_id: country.id,
        default_currency_id: currency.id,
        address: input.address ?? null,
        business_info: businessInfoJson,
      },
    });

    await tx.tenant_memberships.create({
      data: {
        user_id: coreUser.id,
        tenant_id: tenant.id,
        role: "owner",
        is_primary_owner: true,
        status: "invited",
      },
    });

    const createdSubscription = await tx.tenant_subscriptions.create({
      data: {
        tenant_id: tenant.id,
        plan_id: plan.id,
        status: "pending_approval",
        billing_cycle: plan.billing_period,
        start_date: now,
        end_date: null,
        renewal_date: null,
        grace_period_days: plan.default_grace_days,
        price: plan.price,
        currency: plan.currency,
        payment_status: "pending",
        created_by: coreUser.id,
      },
    });

    await tx.tenant_subscription_history.create({
      data: {
        tenant_subscription_id: createdSubscription.id,
        action: "REQUESTED",
        new_data: {
          plan_id: plan.id,
          plan_name: plan.name,
          status: "pending_approval",
          billing_cycle: plan.billing_period,
          payment_status: "pending",
        },
        changed_by: coreUser.id,
      },
    });

    await tx.tenant_onboarding_history.create({
      data: {
        tenant_id: tenant.id,
        event_type: "REGISTRATION_SUBMITTED",
        from_status: null,
        to_status: "pending_approval",
        actor_user_id: coreUser.id,
        notes: `Submitted registration ${requestRef} for plan ${plan.name}`,
        metadata: {
          request_ref: requestRef,
          requested_plan_id: plan.id,
        },
      },
    });

    await tx.platform_audit_logs.create({
      data: {
        tenant_id: tenant.id,
        actor_user_id: coreUser.id,
        actor_email: coreUser.email,
        action: "TENANT_REGISTRATION_SUBMITTED",
        entity_type: "tenants",
        entity_id: tenant.id,
        new_values: {
          tenant_code: tenant.tenant_code,
          request_ref: requestRef,
          clinic_name: input.clinicName,
          requested_plan_id: plan.id,
          country_id: country.id,
          default_currency_id: currency.id,
        },
      },
    });

    const admins = await tx.users.findMany({
      where: { is_platform_admin: true, status: "active" },
      select: { id: true },
    });
    if (admins.length > 0) {
      const groupId = randomUUID();
      await tx.platform_notifications.createMany({
        data: admins.map((adm) => ({
          tenant_id: tenant.id,
          group_id: groupId,
          sender_user_id: coreUser.id,
          recipient_user_id: adm.id,
          title: `New Clinic Registration: ${input.clinicName}`,
          body: `${input.ownerName} (${normalizedEmail}) submitted registration ${requestRef} for ${plan.name}.`,
          category: "tenant_registration",
          priority: "normal",
          deep_link: "/app-owner/tenants",
        })),
        skipDuplicates: true,
      });
    }

    const subscription: TenantSubscriptionRecord = {
      id: createdSubscription.id,
      tenant_id: createdSubscription.tenant_id,
      plan_id: createdSubscription.plan_id,
      plan: {
        id: plan.id,
        name: plan.name,
        billing_period: String(plan.billing_period),
        price: Number(plan.price),
        currency: plan.currency,
      },
      start_date: createdSubscription.start_date.toISOString(),
      end_date: createdSubscription.end_date
        ? createdSubscription.end_date.toISOString()
        : null,
      renewal_date: createdSubscription.renewal_date
        ? createdSubscription.renewal_date.toISOString()
        : null,
      activated_at: createdSubscription.activated_at
        ? createdSubscription.activated_at.toISOString()
        : null,
      grace_period_days: Number(createdSubscription.grace_period_days ?? 7),
      status: String(createdSubscription.status),
      billing_cycle: String(createdSubscription.billing_cycle),
      price: Number(createdSubscription.price),
      discount:
        createdSubscription.discount_amount == null
          ? null
          : Number(createdSubscription.discount_amount),
      currency: createdSubscription.currency,
      payment_status: String(createdSubscription.payment_status),
      payment_reference: createdSubscription.payment_reference ?? null,
      notes: createdSubscription.notes ?? null,
      created_at: createdSubscription.created_at.toISOString(),
      updated_at: createdSubscription.updated_at.toISOString(),
    };

    const profile: TenantOwnerProfileRecord = {
      id: coreUser.id,
      auth_user_id: coreUser.auth_user_id,
      tenant_id: tenant.id,
      clinic_id: tenant.id,
      branch_id: null,
      full_name: coreUser.full_name ?? null,
      email: coreUser.email ?? null,
      phone: coreUser.phone ?? null,
      specialty: specialty?.name ?? null,
      role: "owner",
      is_owner: true,
      status: "inactive",
      is_profile_completed: false,
      created_at: coreUser.created_at.toISOString(),
    };

    return {
      tenantId: tenant.id,
      tenantCode: tenant.tenant_code,
      requestRef,
      slug: tenant.slug,
      status: "pending_approval",
      subscription,
      profile,
    };
  });
}

/**
 * Step 2a of SaaS Onboarding: platform admin requests additional details
 * from a pending applicant, moving `approval_status` to `info_requested`.
 */
export async function requestAdditionalRegistrationInfo(
  rawInput: RequestAdditionalInfoInput,
): Promise<{ readonly tenantId: string; readonly approvalStatus: "info_requested" }> {
  const input = requestAdditionalInfoSchema.parse(rawInput);

  return prismaCore.$transaction(async (tx) => {
    const tenant = await tx.tenants.findUnique({
      where: { id: input.tenantId },
      include: { registration: true },
    });
    if (!tenant || !tenant.registration) {
      throw new Error(`Tenant registration ${input.tenantId} was not found.`);
    }
    if (
      tenant.status !== "pending_approval" ||
      (tenant.approval_status !== "pending" &&
        tenant.approval_status !== "info_requested")
    ) {
      throw new Error(
        `Cannot request info when tenant status="${tenant.status}" and approval_status="${tenant.approval_status}".`,
      );
    }

    const now = new Date();
    const previousApproval = tenant.approval_status;

    await tx.tenants.update({
      where: { id: tenant.id },
      data: { approval_status: "info_requested" },
    });

    await tx.tenant_registrations.update({
      where: { tenant_id: tenant.id },
      data: {
        additional_info_request: input.message,
        reviewed_by: input.actorUserId ?? null,
        reviewed_at: now,
      },
    });

    await tx.tenant_onboarding_history.create({
      data: {
        tenant_id: tenant.id,
        event_type: "ADDITIONAL_INFO_REQUESTED",
        from_status: previousApproval,
        to_status: "info_requested",
        actor_user_id: input.actorUserId ?? null,
        notes: input.message,
      },
    });

    await tx.platform_audit_logs.create({
      data: {
        tenant_id: tenant.id,
        actor_user_id: input.actorUserId ?? null,
        actor_email: input.actorEmail ?? null,
        action: "TENANT_REGISTRATION_INFO_REQUESTED",
        entity_type: "tenant_registrations",
        entity_id: tenant.registration.id,
        old_values: { approval_status: previousApproval },
        new_values: {
          approval_status: "info_requested",
          additional_info_request: input.message,
        },
      },
    });

    await tx.platform_notifications.create({
      data: {
        tenant_id: tenant.id,
        group_id: randomUUID(),
        sender_user_id: input.actorUserId ?? null,
        recipient_user_id: tenant.owner_user_id,
        title: `Additional Information Requested (${tenant.tenant_name})`,
        body: input.message,
        category: "tenant_registration",
        priority: "high",
        deep_link: "/onboarding",
      },
    });

    return { tenantId: tenant.id, approvalStatus: "info_requested" };
  });
}

/**
 * Step 2b of SaaS Onboarding: platform admin rejects a pending registration
 * with an audited reason.
 */
export async function rejectTenantRegistration(
  rawInput: RejectRegistrationInput,
): Promise<{ readonly tenantId: string; readonly status: "rejected" }> {
  const input = rejectRegistrationSchema.parse(rawInput);

  return prismaCore.$transaction(async (tx) => {
    const tenant = await tx.tenants.findUnique({
      where: { id: input.tenantId },
      include: { registration: true },
    });
    if (!tenant) {
      throw new Error(`Tenant ${input.tenantId} was not found.`);
    }
    if (tenant.status !== "pending_approval") {
      throw new Error(
        `Only pending_approval tenants can be rejected (current status="${tenant.status}").`,
      );
    }

    const now = new Date();

    await tx.tenants.update({
      where: { id: tenant.id },
      data: {
        status: "rejected",
        approval_status: "rejected",
        subscription_status: "cancelled",
      },
    });

    await tx.tenant_subscriptions.updateMany({
      where: { tenant_id: tenant.id },
      data: {
        status: "cancelled",
        updated_by: input.actorUserId ?? null,
      },
    });

    if (tenant.registration) {
      await tx.tenant_registrations.update({
        where: { id: tenant.registration.id },
        data: {
          rejection_reason: input.reason,
          reviewed_by: input.actorUserId ?? null,
          reviewed_at: now,
        },
      });
    }

    await tx.tenant_onboarding_history.create({
      data: {
        tenant_id: tenant.id,
        event_type: "REGISTRATION_REJECTED",
        from_status: tenant.status,
        to_status: "rejected",
        actor_user_id: input.actorUserId ?? null,
        notes: input.reason,
      },
    });

    await tx.platform_audit_logs.create({
      data: {
        tenant_id: tenant.id,
        actor_user_id: input.actorUserId ?? null,
        actor_email: input.actorEmail ?? null,
        action: "TENANT_REGISTRATION_REJECTED",
        entity_type: "tenants",
        entity_id: tenant.id,
        old_values: { status: tenant.status, approval_status: tenant.approval_status },
        new_values: {
          status: "rejected",
          approval_status: "rejected",
          rejection_reason: input.reason,
        },
      },
    });

    await tx.platform_notifications.create({
      data: {
        tenant_id: tenant.id,
        group_id: randomUUID(),
        sender_user_id: input.actorUserId ?? null,
        recipient_user_id: tenant.owner_user_id,
        title: `Registration Declined (${tenant.tenant_name})`,
        body: input.reason,
        category: "tenant_registration",
        priority: "high",
        deep_link: "/onboarding",
      },
    });

    return { tenantId: tenant.id, status: "rejected" };
  });
}

/**
 * Step 3 of SaaS Onboarding: approve registration, validate plan, generate and
 * lock immutable schema name, create central subscription, and enqueue async
 * `initial_provision` job without executing DDL inside the HTTP request.
 */
export async function approveTenantRegistration(
  rawInput: ApproveRegistrationInput,
): Promise<ApproveRegistrationResult> {
  const input = approveRegistrationSchema.parse(rawInput);

  return prismaCore.$transaction(async (tx) => {
    const tenant = await tx.tenants.findUnique({
      where: { id: input.tenantId },
      include: { registration: true },
    });
    if (!tenant) {
      throw new Error(`Tenant ${input.tenantId} was not found.`);
    }

    const canApprove =
      tenant.status === "pending_approval" ||
      tenant.status === "rejected" ||
      (tenant.status === "provisioning" && tenant.approval_status === "pending");
    if (!canApprove) {
      throw new Error(
        `Tenant ${tenant.id} is not eligible for approval (status="${tenant.status}", approval_status="${tenant.approval_status}").`,
      );
    }

    const effectivePlanId = input.planId ?? tenant.registration?.requested_plan_id;
    if (!effectivePlanId) {
      throw new Error(
        `No subscription plan specified and tenant ${tenant.id} has no requested plan.`,
      );
    }

    const plan = await tx.subscription_plans.findFirst({
      where: {
        id: effectivePlanId,
        status: "active",
        deleted_at: null,
      },
    });
    if (!plan) {
      throw new Error(`Selected subscription plan ${effectivePlanId} is not active.`);
    }

    const clinicName = tenant.registration?.clinic_name || tenant.tenant_name;
    let schemaName = tenant.schema_name;
    if (!schemaName) {
      const schemaRows = await tx.$queryRaw<Array<{ schema_name: string }>>`
        SELECT clinic_core.generate_tenant_schema_name(${tenant.tenant_name}, ${clinicName}, ${tenant.tenant_code}) AS schema_name
      `;
      schemaName = assertValidTenantSchemaName(schemaRows[0]?.schema_name);
    } else {
      schemaName = assertValidTenantSchemaName(schemaName);
    }

    const now = new Date();
    const billingCycle = input.billingCycle ?? plan.billing_period;
    const isTrial = Boolean(input.startAsTrial && plan.trial_days > 0);
    const effectiveStartDate = input.startDate ?? now;
    if (Number.isNaN(effectiveStartDate.getTime())) {
      throw new Error("Invalid subscription start date.");
    }
    const { endDate: computedEndDate } = subscriptionWindow(
      billingCycle,
      effectiveStartDate,
    );
    const resolvedEndDate =
      billingCycle === "lifetime"
        ? null
        : input.endDate !== undefined
          ? input.endDate
          : computedEndDate;
    if (
      resolvedEndDate &&
      resolvedEndDate.getTime() < effectiveStartDate.getTime()
    ) {
      throw new Error("End date must be on or after the start date.");
    }

    const trialEndsAt = isTrial
      ? new Date(
          effectiveStartDate.getTime() + plan.trial_days * 24 * 60 * 60 * 1000,
        )
      : null;
    const finalEndDate = isTrial ? (input.endDate ?? trialEndsAt) : resolvedEndDate;
    const subStatus = isTrial ? "trial" : "active";
    const gracePeriodDays = input.gracePeriodDays ?? plan.default_grace_days;
    const paymentStatus = input.paymentStatus ?? (isTrial ? "pending" : "succeeded");
    const effectivePrice = input.price !== undefined ? input.price : plan.price;
    const effectiveCurrency = input.currency ?? plan.currency;

    await tx.tenants.update({
      where: { id: tenant.id },
      data: {
        schema_name: schemaName,
        status: "provisioning",
        approval_status: "approved",
        provisioning_status: "queued",
        subscription_status: subStatus,
        approved_at: tenant.approved_at ?? now,
      },
    });

    if (tenant.registration) {
      await tx.tenant_registrations.update({
        where: { id: tenant.registration.id },
        data: {
          schema_name: schemaName,
          requested_plan_id: plan.id,
          reviewed_by: input.actorUserId ?? null,
          reviewed_at: now,
          rejection_reason: null,
        },
      });
    }

    const subscription = await tx.tenant_subscriptions.upsert({
      where: { tenant_id: tenant.id },
      update: {
        plan_id: plan.id,
        status: subStatus,
        billing_cycle: billingCycle,
        start_date: effectiveStartDate,
        end_date: finalEndDate,
        trial_ends_at: trialEndsAt,
        renewal_date: finalEndDate,
        activated_at: now,
        grace_period_days: gracePeriodDays,
        price: effectivePrice,
        discount_amount: input.discount ?? null,
        currency: effectiveCurrency,
        payment_status: paymentStatus,
        payment_reference: input.paymentReference ?? null,
        notes: input.notes ?? null,
        updated_by: input.actorUserId ?? null,
      },
      create: {
        tenant_id: tenant.id,
        plan_id: plan.id,
        status: subStatus,
        billing_cycle: billingCycle,
        start_date: effectiveStartDate,
        end_date: finalEndDate,
        trial_ends_at: trialEndsAt,
        renewal_date: finalEndDate,
        activated_at: now,
        grace_period_days: gracePeriodDays,
        price: effectivePrice,
        discount_amount: input.discount ?? null,
        currency: effectiveCurrency,
        payment_status: paymentStatus,
        payment_reference: input.paymentReference ?? null,
        notes: input.notes ?? null,
        created_by: input.actorUserId ?? null,
      },
      select: { id: true },
    });

    if (paymentStatus === "succeeded") {
      const paidAmount = Math.max(
        0,
        Number(effectivePrice) - Number(input.discount ?? 0),
      );
      if (paidAmount > 0 && tx.billing_payments) {
        await tx.billing_payments.create({
          data: {
            tenant_id: tenant.id,
            subscription_id: subscription.id,
            amount: paidAmount,
            currency: effectiveCurrency,
            status: "succeeded",
            transaction_ref: input.paymentReference ?? null,
            paid_at: now,
            reconciled_at: now,
            reconciled_by: input.actorUserId ?? null,
            notes: input.notes ?? null,
          },
        });
      }
    }

    await tx.tenant_subscription_history.create({
      data: {
        tenant_subscription_id: subscription.id,
        action: "APPROVED",
        new_data: {
          plan_id: plan.id,
          plan_code: plan.plan_code,
          status: subStatus,
          billing_cycle: billingCycle,
          payment_status: paymentStatus,
        },
        changed_by: input.actorUserId ?? null,
      },
    });

    const existingJob = await tx.provisioning_jobs.findFirst({
      where: {
        tenant_id: tenant.id,
        job_type: "initial_provision",
        status: { in: ["queued", "running"] },
      },
      select: { id: true },
    });

    const targetVersion = getLatestTenantMigrationVersion();
    const job = existingJob
      ? { id: existingJob.id, deduplicated: true }
      : {
          id: (
            await tx.provisioning_jobs.create({
              data: {
                tenant_id: tenant.id,
                schema_name: schemaName,
                job_type: "initial_provision",
                status: "queued",
                target_migration_version: targetVersion,
                max_attempts: 3,
                created_by: input.actorUserId ?? null,
              },
              select: { id: true },
            })
          ).id,
          deduplicated: false,
        };

    await tx.tenant_onboarding_history.create({
      data: {
        tenant_id: tenant.id,
        event_type: "TENANT_APPROVED",
        from_status: tenant.status,
        to_status: "provisioning",
        actor_user_id: input.actorUserId ?? null,
        notes: `Approved on plan ${plan.name}; queued schema ${schemaName} (job ${job.id})`,
        metadata: {
          schema_name: schemaName,
          plan_id: plan.id,
          subscription_id: subscription.id,
          job_id: job.id,
        },
      },
    });

    await tx.platform_audit_logs.create({
      data: {
        tenant_id: tenant.id,
        actor_user_id: input.actorUserId ?? null,
        actor_email: input.actorEmail ?? null,
        action: "TENANT_REGISTRATION_APPROVED",
        entity_type: "tenants",
        entity_id: tenant.id,
        old_values: {
          status: tenant.status,
          approval_status: tenant.approval_status,
        },
        new_values: {
          status: "provisioning",
          approval_status: "approved",
          schema_name: schemaName,
          plan_id: plan.id,
          job_id: job.id,
        },
      },
    });

    return {
      tenantId: tenant.id,
      tenantCode: tenant.tenant_code,
      schemaName,
      subscriptionId: subscription.id,
      jobId: job.id,
      deduplicatedJob: job.deduplicated,
    };
  });
}

/**
 * Direct tenant creation by the platform owner (`/app-owner/tenants/new`):
 * creates the core user, approved tenant, registration (with generated
 * schema_name), active subscription, and queued initial_provision job inside
 * `clinic_core`.
 */
export async function createDirectTenantInCore(
  rawInput: CreateDirectTenantInput,
): Promise<CreateDirectTenantResult> {
  const input = createDirectTenantSchema.parse(rawInput);
  const normalizedEmail = input.ownerEmail.toLowerCase();

  const [plan, country, currency] = await Promise.all([
    prismaCore.subscription_plans.findFirst({
      where: {
        id: input.planId,
        status: "active",
        deleted_at: null,
      },
    }),
    prismaCore.countries.findFirst({
      where: { id: input.countryId, is_active: true, deleted_at: null },
      select: { id: true },
    }),
    prismaCore.currencies.findFirst({
      where: { id: input.currencyId, is_active: true, deleted_at: null },
      select: { id: true },
    }),
  ]);
  if (!plan) {
    throw new Error("Selected plan is not available.");
  }
  if (!country) {
    throw new Error("Selected country is not available.");
  }
  if (!currency) {
    throw new Error("Selected currency is not available.");
  }

  return prismaCore.$transaction(async (tx) => {
    const now = new Date();
    const coreUser = await tx.users.upsert({
      where: { auth_user_id: input.authUserId },
      update: {
        email: normalizedEmail,
        full_name: input.ownerName,
        phone: input.ownerPhone ?? undefined,
        status: "active",
      },
      create: {
        auth_user_id: input.authUserId,
        email: normalizedEmail,
        full_name: input.ownerName,
        phone: input.ownerPhone ?? null,
        status: "active",
      },
      select: { id: true },
    });

    const codeRows = await tx.$queryRaw<Array<{ code: string }>>`
      SELECT clinic_core.next_tenant_code() AS code
    `;
    const refRows = await tx.$queryRaw<Array<{ nextval: bigint | number }>>`
      SELECT nextval('clinic_core.tenant_request_ref_seq') AS nextval
    `;
    const tenantCode = codeRows[0]?.code;
    const seqValue = refRows[0]?.nextval;
    if (!tenantCode || seqValue === undefined || seqValue === null) {
      throw new Error("Failed to allocate tenant code or request reference.");
    }
    const requestRef = formatRequestRef(seqValue, now.getUTCFullYear());

    const baseSlug = normalizeTenantBaseSlug(input.clinicName);
    const existingSlug = await tx.tenants.findFirst({
      where: { slug: baseSlug },
      select: { id: true },
    });
    const codeSuffix = tenantCode.toLowerCase().replace(/[^a-z0-9]/g, "");
    const slug = existingSlug
      ? `${baseSlug.slice(0, 63 - codeSuffix.length - 1)}_${codeSuffix}`
      : baseSlug;

    const schemaRows = await tx.$queryRaw<Array<{ schema_name: string }>>`
      SELECT clinic_core.generate_tenant_schema_name(${input.clinicName}, ${input.clinicName}, ${tenantCode}) AS schema_name
    `;
    const schemaName = assertValidTenantSchemaName(schemaRows[0]?.schema_name);

    const businessInfo: Record<string, unknown> = {
      initial_branch: {
        name: input.branchName?.trim() || "Main Branch",
        address: input.branchAddress?.trim() || null,
        phone: input.branchPhone?.trim() || null,
      },
      ...(input.specialtyIds.length > 0
        ? { doctor_specialty_ids: input.specialtyIds }
        : {}),
    };

    const tenant = await tx.tenants.create({
      data: {
        tenant_code: tenantCode,
        slug,
        tenant_name: input.clinicName,
        owner_user_id: coreUser.id,
        schema_name: schemaName,
        status: "provisioning",
        approval_status: "approved",
        provisioning_status: "queued",
        subscription_status: "active",
        approved_at: now,
        contact_email: input.clinicEmail || normalizedEmail,
        contact_phone: input.clinicPhone || input.ownerPhone || null,
        country_id: country.id,
        default_currency_id: currency.id,
        address: input.branchAddress || null,
        business_info: businessInfo as Prisma.InputJsonValue,
        created_by: input.actorUserId ?? coreUser.id,
      },
      select: { id: true, tenant_code: true },
    });

    await tx.tenant_registrations.create({
      data: {
        tenant_id: tenant.id,
        request_ref: requestRef,
        schema_name: schemaName,
        requested_plan_id: plan.id,
        specialty_id: input.specialtyId ?? null,
        applicant_name: input.ownerName,
        applicant_email: normalizedEmail,
        applicant_phone: input.ownerPhone ?? null,
        clinic_name: input.clinicName,
        registration_number: input.registrationNumber ?? null,
        country_id: country.id,
        default_currency_id: currency.id,
        address: input.branchAddress ?? null,
        business_info: businessInfo as Prisma.InputJsonValue,
        reviewed_by: input.actorUserId ?? null,
        reviewed_at: now,
      },
    });

    await tx.tenant_memberships.create({
      data: {
        user_id: coreUser.id,
        tenant_id: tenant.id,
        role: "owner",
        is_primary_owner: true,
        status: "active",
      },
    });

    const { startDate, endDate } = subscriptionWindow(plan.billing_period, now);
    const subscription = await tx.tenant_subscriptions.create({
      data: {
        tenant_id: tenant.id,
        plan_id: plan.id,
        status: "active",
        billing_cycle: plan.billing_period,
        start_date: startDate,
        end_date: endDate,
        renewal_date: endDate,
        activated_at: now,
        grace_period_days: plan.default_grace_days ?? 7,
        price: plan.price,
        currency: plan.currency,
        payment_status: "succeeded",
        created_by: input.actorUserId ?? null,
      },
      select: { id: true },
    });

    if (Number(plan.price) > 0 && tx.billing_payments) {
      await tx.billing_payments.create({
        data: {
          tenant_id: tenant.id,
          subscription_id: subscription.id,
          amount: Number(plan.price),
          currency: plan.currency,
          status: "succeeded",
          paid_at: now,
          reconciled_at: now,
          reconciled_by: input.actorUserId ?? null,
        },
      });
    }

    await tx.tenant_subscription_history.create({
      data: {
        tenant_subscription_id: subscription.id,
        action: "CREATED",
        new_data: {
          plan_id: plan.id,
          status: "active",
          billing_cycle: plan.billing_period,
          payment_status: "succeeded",
        },
        changed_by: input.actorUserId ?? null,
      },
    });

    const targetVersion = getLatestTenantMigrationVersion();
    const job = await tx.provisioning_jobs.create({
      data: {
        tenant_id: tenant.id,
        schema_name: schemaName,
        job_type: "initial_provision",
        status: "queued",
        target_migration_version: targetVersion,
        max_attempts: 3,
        created_by: input.actorUserId ?? null,
      },
      select: { id: true },
    });

    await tx.tenant_onboarding_history.create({
      data: {
        tenant_id: tenant.id,
        event_type: "TENANT_CREATED",
        from_status: null,
        to_status: "provisioning",
        actor_user_id: input.actorUserId ?? null,
        notes: `Created directly by platform admin on plan ${plan.name}; queued schema ${schemaName}`,
        metadata: {
          schema_name: schemaName,
          plan_id: plan.id,
          subscription_id: subscription.id,
          job_id: job.id,
        },
      },
    });

    await tx.platform_audit_logs.create({
      data: {
        tenant_id: tenant.id,
        actor_user_id: input.actorUserId ?? null,
        actor_email: input.actorEmail ?? null,
        action: "TENANT_CREATED",
        entity_type: "tenants",
        entity_id: tenant.id,
        new_values: {
          name: input.clinicName,
          schema_name: schemaName,
          plan_id: plan.id,
          owner_email: normalizedEmail,
          job_id: job.id,
        },
      },
    });

    return {
      tenantId: tenant.id,
      tenantCode: tenant.tenant_code,
      requestRef,
      schemaName,
      subscriptionId: subscription.id,
      jobId: job.id,
      coreUserId: coreUser.id,
    };
  });
}
