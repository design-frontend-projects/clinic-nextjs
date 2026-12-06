import { z } from "zod";
import { optionalPhoneSchema, requiredPhoneSchema } from "@/lib/phone";
import {
  billingPeriodEnum,
  paymentStatusEnum,
  type TenantOwnerProfileRecord,
  type TenantSubscriptionRecord,
} from "@/types/subscription.types";
import type { TenantAccessDenied } from "@/lib/tenant-access";

export type TenantEmailConflictCode =
  | "pending_approval"
  | "provisioning"
  | "active_account"
  | "suspended"
  | "rejected"
  | "archived"
  | "platform_admin";

/**
 * Default English validation messages for `tenantRequestSchema`.
 * Client forms pass localized strings via `createTenantRequestSchema`.
 */
export const DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES = {
  fullNameMin: "Full name must be at least 2 characters",
  fullNameMax: "Full name must be 160 characters or fewer",
  emailInvalid: "Please enter a valid email address",
  emailMax: "Email address must be 254 characters or fewer",
  phoneInvalid: "Please enter a valid phone number",
  passwordMin: "Password must be at least 8 characters",
  passwordMax: "Password must be 128 characters or fewer",
  passwordComplexity:
    "Password must include at least one letter and one number",
  confirmPasswordRequired: "Please confirm your password",
  passwordsMismatch: "Passwords do not match",
  clinicNameMin: "Clinic name must be at least 2 characters",
  clinicNameMax: "Clinic name must be 160 characters or fewer",
  registrationNumberMax: "Registration number must be 80 characters or fewer",
  clinicEmailInvalid: "Please enter a valid clinic email",
  clinicEmailMax: "Clinic email must be 254 characters or fewer",
  clinicPhoneInvalid: "Please enter a valid clinic phone number",
  countryRequired: "Please select a country",
  currencyRequired: "Please select a currency",
  specialtyRequired: "Please select a clinic specialty",
  planRequired: "Please select a subscription plan",
} as const;

export type TenantRequestValidationMessages = Record<
  keyof typeof DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES,
  string
>;

/**
 * Create a tenant account request Zod schema with optional localized messages.
 * Keeps DB-synchronized constraints in a single place across client & server.
 */
export function createTenantRequestSchema(
  messages: Partial<TenantRequestValidationMessages> = {},
) {
  const m = { ...DEFAULT_TENANT_REQUEST_VALIDATION_MESSAGES, ...messages };

  return z
    .object({
      fullName: z
        .string()
        .trim()
        .min(2, m.fullNameMin)
        .max(160, m.fullNameMax),
      email: z
        .string()
        .trim()
        .email(m.emailInvalid)
        .max(254, m.emailMax),
      phone: requiredPhoneSchema(m.phoneInvalid),
      password: z
        .string()
        .min(8, m.passwordMin)
        .max(128, m.passwordMax)
        .refine(
          (val) => /[A-Za-z]/.test(val) && /\d/.test(val),
          m.passwordComplexity,
        ),
      confirmPassword: z.string().min(8, m.confirmPasswordRequired),
      clinicName: z
        .string()
        .trim()
        .min(2, m.clinicNameMin)
        .max(160, m.clinicNameMax),
      registrationNumber: z
        .string()
        .trim()
        .max(80, m.registrationNumberMax)
        .optional()
        .or(z.literal("")),
      clinicEmail: z
        .string()
        .trim()
        .email(m.clinicEmailInvalid)
        .max(254, m.clinicEmailMax)
        .optional()
        .or(z.literal("")),
      clinicPhone: optionalPhoneSchema(m.clinicPhoneInvalid),
      countryId: z.string().uuid(m.countryRequired),
      currencyId: z.string().uuid(m.currencyRequired),
      specialtyId: z.string().uuid(m.specialtyRequired),
      planId: z.string().uuid(m.planRequired),
    })
    .refine((val) => val.password === val.confirmPassword, {
      message: m.passwordsMismatch,
      path: ["confirmPassword"],
    });
}

/**
 * Public self-service tenant account request payload submitted on `/sign-up`.
 * The applicant supplies their chosen password upfront; the account stays
 * `pending_approval` until a platform admin approves it.
 */
export const tenantRequestSchema = createTenantRequestSchema();

export type TenantRequestFormData = z.input<typeof tenantRequestSchema>;
export type TenantRequestData = z.output<typeof tenantRequestSchema>;

export type CheckTenantEmailAvailabilityResult =
  | { available: true }
  | {
      available: false;
      conflictCode: TenantEmailConflictCode;
      message: string;
    }
  | { available: null; error: string };

export type RequestTenantAccountResult =
  | {
      success: true;
      tenantCode: string;
      requestRef: string;
      clinicName: string;
      email: string;
      subscription: TenantSubscriptionRecord;
      profile: TenantOwnerProfileRecord;
    }
  | {
      error: string;
      fieldErrors?: Partial<Record<keyof TenantRequestFormData, string>>;
      conflictCode?: TenantEmailConflictCode;
    };

/**
 * Default English validation messages for `checkRequestStatusSchema`.
 * Client forms pass localized strings via `createCheckRequestStatusSchema`.
 */
export const DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES = {
  refRequired: "Reference number is required",
  emailInvalid: "Please enter a valid email address",
} as const;

export type CheckRequestStatusValidationMessages = Record<
  keyof typeof DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES,
  string
>;

/**
 * Create a request-status lookup Zod schema with optional localized messages.
 */
export function createCheckRequestStatusSchema(
  messages: Partial<CheckRequestStatusValidationMessages> = {},
) {
  const m = {
    ...DEFAULT_CHECK_REQUEST_STATUS_VALIDATION_MESSAGES,
    ...messages,
  };

  return z.object({
    requestRef: z.string().trim().min(3, m.refRequired),
    email: z.string().trim().email(m.emailInvalid),
  });
}

/** Public status lookup payload for `/request-status`. */
export const checkRequestStatusSchema = createCheckRequestStatusSchema();

export type CheckRequestStatusData = z.infer<typeof checkRequestStatusSchema>;

export type TenantRequestInvoiceSummary = {
  invoiceNumber: string;
  status: string;
  totalAmount: number;
  amountPaid: number;
  currency: string;
  dueDate: string;
  paidAt: string | null;
};

export type TenantRequestStatusDetails = {
  requestRef: string;
  clinicName: string;
  status: string;
  planName: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  rejectionReason: string | null;
  paymentStatus: string | null;
  startDate: string | null;
  endDate: string | null;
  latestInvoice?: TenantRequestInvoiceSummary | null;
};

export type TenantRequestStatusResult =
  | { success: true; request: TenantRequestStatusDetails }
  | { error: string };

/** App-owner approval payload for an `under_review` / `rejected` tenant request. */
export const approveTenantRequestSchema = z.object({
  tenantId: z.string().uuid(),
  planId: z.string().uuid("Select a subscription plan"),
  clinicStatus: z.enum(["active", "trial"]).default("active"),
  billingCycle: billingPeriodEnum,
  price: z.coerce.number().min(0, "Price must be zero or more"),
  discount: z.coerce.number().min(0).optional().nullable(),
  currency: z.string().trim().min(1).default("USD"),
  startDate: z.string().min(1, "Start date is required"),
  endDate: z.string().optional().nullable(),
  gracePeriodDays: z.coerce.number().int().min(0).max(365).default(7),
  paymentStatus: paymentStatusEnum.default("succeeded"),
  paymentReference: z.string().trim().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

export type ApproveTenantRequestFormData = z.input<typeof approveTenantRequestSchema>;
export type ApproveTenantRequestData = z.output<typeof approveTenantRequestSchema>;

/** App-owner rejection payload for an `under_review` tenant request. */
export const rejectTenantRequestSchema = z.object({
  tenantId: z.string().uuid(),
  reason: z.string().trim().max(1000).optional().nullable(),
});

export type RejectTenantRequestData = z.infer<typeof rejectTenantRequestSchema>;

export type CompleteSignInResult =
  | { blocked: false; redirectPath: string }
  | { blocked: true; access: TenantAccessDenied };
