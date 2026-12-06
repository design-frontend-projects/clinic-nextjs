import { z } from "zod";
import {
  billingPeriodEnum,
  paymentStatusEnum,
  type TenantOwnerProfileRecord,
  type TenantSubscriptionRecord,
} from "@/types/subscription.types";
import type { TenantAccessDenied } from "@/lib/tenant-access";

const PHONE_RE = /^[+]?[\d\s\-()]{7,20}$/;

const hasAtLeastSevenDigits = (value: string) =>
  value.replace(/\D/g, "").length >= 7;

export type TenantEmailConflictCode =
  | "pending_approval"
  | "provisioning"
  | "active_account"
  | "suspended"
  | "rejected"
  | "archived"
  | "platform_admin";

/**
 * Public self-service tenant account request payload submitted on `/sign-up`.
 * The applicant supplies their chosen password upfront; the account stays
 * `pending_approval` until a platform admin approves it.
 */
export const tenantRequestSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, "Full name must be at least 2 characters")
      .max(160, "Full name must be 160 characters or fewer"),
    email: z
      .string()
      .trim()
      .email("Please enter a valid email address")
      .max(254, "Email address must be 254 characters or fewer"),
    phone: z
      .string()
      .trim()
      .regex(PHONE_RE, "Please enter a valid phone number")
      .refine(hasAtLeastSevenDigits, "Please enter a valid phone number"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be 128 characters or fewer")
      .refine(
        (val) => /[A-Za-z]/.test(val) && /\d/.test(val),
        "Password must include at least one letter and one number",
      ),
    confirmPassword: z.string().min(8, "Please confirm your password"),
    clinicName: z
      .string()
      .trim()
      .min(2, "Clinic name must be at least 2 characters")
      .max(160, "Clinic name must be 160 characters or fewer"),
    registrationNumber: z
      .string()
      .trim()
      .max(80, "Registration number must be 80 characters or fewer")
      .optional()
      .or(z.literal("")),
    clinicEmail: z
      .string()
      .trim()
      .email("Please enter a valid clinic email")
      .max(254, "Clinic email must be 254 characters or fewer")
      .optional()
      .or(z.literal("")),
    clinicPhone: z
      .string()
      .trim()
      .refine(
        (val) =>
          val === "" || (PHONE_RE.test(val) && hasAtLeastSevenDigits(val)),
        "Please enter a valid clinic phone number",
      )
      .optional()
      .or(z.literal("")),
    specialtyId: z.string().uuid("Please select a clinic specialty"),
    planId: z.string().uuid("Please select a subscription plan"),
  })
  .refine((val) => val.password === val.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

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

/** Public status lookup payload for `/request-status`. */
export const checkRequestStatusSchema = z.object({
  requestRef: z.string().trim().min(3, "Reference number is required"),
  email: z.string().trim().email("Please enter a valid email address"),
});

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
