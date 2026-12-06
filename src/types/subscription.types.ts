import { z } from "zod";

export const billingPeriodEnum = z.enum([
  "monthly",
  "quarterly",
  "semi_annual",
  "annual",
  "lifetime",
]);

export const planStatusEnum = z.enum(["active", "inactive", "archived"]);

export const subscriptionStatusEnum = z.enum([
  "pending_approval",
  "trial",
  "active",
  "past_due",
  "grace_period",
  "expired",
  "suspended",
  "cancelled",
]);

/** A feature row attached to a plan. */
export const planFeatureSchema = z.object({
  feature_name: z.string().min(1, "Feature name is required"),
  is_enabled: z.boolean().default(true),
});

/** Optional integer limit (blank field → null). */
const optionalLimit = z
  .union([z.coerce.number().int().min(0), z.literal(""), z.null()])
  .transform((v) => (v === "" || v === null ? null : v))
  .optional();

/** Create/update payload for a subscription plan. */
export const subscriptionPlanSchema = z.object({
  id: z.string().uuid().optional(),
  plan_code: z.string().trim().max(64).optional().nullable(),
  name: z.string().min(1, "Plan name is required"),
  description: z.string().optional().nullable(),
  billing_period: billingPeriodEnum,
  trial_days: z.coerce.number().int().min(0).default(14),
  default_grace_days: z.coerce.number().int().min(0).max(365).default(7),
  price: z.coerce.number().min(0, "Price must be zero or more"),
  currency: z.string().min(1).default("USD"),
  max_users: optionalLimit,
  max_storage_mb: optionalLimit,
  max_branches: optionalLimit,
  max_doctors: optionalLimit,
  max_appointments: optionalLimit,
  max_patients: optionalLimit,
  api_limits: optionalLimit,
  is_public: z.boolean().default(true),
  status: planStatusEnum.default("active"),
  display_order: z.coerce.number().int().min(0).default(0),
  public_notes: z.string().optional().nullable(),
  internal_notes: z.string().optional().nullable(),
  features: z.array(planFeatureSchema).default([]),
});

export type SubscriptionPlanFormData = z.input<typeof subscriptionPlanSchema>;
export type SubscriptionPlanData = z.output<typeof subscriptionPlanSchema>;

export const platformPaymentStatusEnum = z.enum([
  "pending",
  "succeeded",
  "failed",
  "refunded",
]);
export type PlatformPaymentStatusValue = z.infer<typeof platformPaymentStatusEnum>;

export function normalizePlatformPaymentStatus(
  value: string | null | undefined,
): PlatformPaymentStatusValue {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "paid" || normalized === "succeeded") return "succeeded";
  if (normalized === "failed") return "failed";
  if (normalized === "refunded") return "refunded";
  return "pending";
}

export const paymentStatusEnum = z
  .enum(["pending", "succeeded", "failed", "refunded", "paid"])
  .transform(
    (val): PlatformPaymentStatusValue => (val === "paid" ? "succeeded" : val),
  );

/** Assign / change a tenant's subscription plan. */
export const tenantSubscriptionSchema = z.object({
  tenant_id: z.string().uuid(),
  plan_id: z.string().uuid(),
  billing_cycle: billingPeriodEnum,
  price: z.coerce.number().min(0),
  currency: z.string().min(1).default("USD"),
  status: subscriptionStatusEnum.default("active"),
  discount: z.coerce.number().min(0).optional().nullable(),
  notes: z.string().optional().nullable(),
  start_date: z.string().optional().nullable(),
  end_date: z.string().optional().nullable(),
  payment_status: paymentStatusEnum.optional(),
  payment_reference: z.string().optional().nullable(),
  grace_period_days: z.coerce.number().int().min(0).max(365).optional(),
});

export type TenantSubscriptionData = z.infer<typeof tenantSubscriptionSchema>;

/** Full upsert payload for the app-owner tenant-subscription action. */
export const tenantSubscriptionUpsertSchema = z.object({
  tenant_id: z.string().uuid(),
  plan_id: z.string().uuid(),
  status: subscriptionStatusEnum.default("active"),
  start_date: z.string().min(1, "Start date is required"),
  end_date: z.string().optional().nullable(),
  price: z.coerce.number().min(0),
  discount: z.coerce.number().min(0).optional().nullable(),
  billing_cycle: billingPeriodEnum,
  payment_status: paymentStatusEnum.default("pending"),
  payment_reference: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

export type TenantSubscriptionUpsertData = z.infer<
  typeof tenantSubscriptionUpsertSchema
>;

/** Publicly-exposed subscription plan (landing page / onboarding picker). */
export type PublicPlanFeature = {
  feature_name: string;
  is_enabled: boolean;
};

export type PublicPlan = {
  id: string;
  name: string;
  description: string | null;
  billing_period: z.infer<typeof billingPeriodEnum>;
  trial_days: number;
  price: number;
  currency: string;
  max_users: number | null;
  max_branches: number | null;
  max_doctors: number | null;
  public_notes: string | null;
  display_order: number;
  features: PublicPlanFeature[];
};

export interface TenantSubscriptionPlanSummary {
  id: string;
  name: string;
  billing_period: string;
  price: number;
  currency: string;
}

export interface TenantSubscriptionRecord {
  id: string;
  tenant_id: string;
  plan_id: string;
  plan: TenantSubscriptionPlanSummary | null;
  start_date: string;
  end_date: string | null;
  renewal_date: string | null;
  activated_at: string | null;
  grace_period_days: number;
  status: string;
  billing_cycle: string;
  price: number;
  discount: number | null;
  currency: string;
  payment_status: string;
  payment_reference: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface TenantOwnerProfileRecord {
  id: string;
  auth_user_id: string;
  tenant_id: string | null;
  clinic_id: string | null;
  branch_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  specialty: string | null;
  role: string | null;
  is_owner: boolean;
  status: string;
  is_profile_completed: boolean;
  created_at: string;
}

export interface TenantAccountSnapshot {
  subscription: TenantSubscriptionRecord | null;
  profile: TenantOwnerProfileRecord;
}
