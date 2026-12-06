import { z } from "zod";
import { subscriptionWindow } from "@/lib/subscription-provisioning";

export const BILLING_CYCLES = [
  "monthly",
  "quarterly",
  "semi_annual",
  "annual",
  "lifetime",
] as const;

export type BillingCycle = (typeof BILLING_CYCLES)[number];
export type ClinicActivationStatus = "active" | "trial";
export type PaymentStatusOption = "succeeded" | "pending";

export const REJECTION_REASON_MAX_LENGTH = 1000;

const DATE_INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Formats a Date using local calendar fields (`YYYY-MM-DD`) so DatePicker
 * selections never shift backward/forward across UTC timezone boundaries.
 */
export function formatLocalDateInput(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Parses a `YYYY-MM-DD` string into a local-midnight Date, rejecting
 * out-of-range calendar dates (e.g. `2026-02-31`).
 */
export function parseLocalDateInput(value: string): Date | undefined {
  const match = DATE_INPUT_RE.exec(value.trim());
  if (!match) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return undefined;
  }

  return parsed;
}

/**
 * Derives the default `YYYY-MM-DD` end date from a start date string and
 * billing cycle. Returns an empty string for `lifetime` or invalid starts.
 */
export function computeAutoEndDate(
  startStr: string,
  cycle: BillingCycle,
): string {
  if (cycle === "lifetime" || !startStr) return "";
  const parsedLocal = parseLocalDateInput(startStr);
  if (!parsedLocal) return "";

  const { endDate } = subscriptionWindow(cycle, parsedLocal);
  return endDate ? formatLocalDateInput(endDate) : "";
}

/**
 * Computes the whole-day duration between two `YYYY-MM-DD` dates, or `null`
 * for `lifetime` subscriptions, invalid dates, or inverted date ranges.
 */
export function computeSubscriptionDays(
  startStr: string,
  endStr: string,
  cycle: BillingCycle,
): number | null {
  if (cycle === "lifetime") return null;
  const start = parseLocalDateInput(startStr);
  const end = parseLocalDateInput(endStr);
  if (!start || !end) return null;

  const startUtc = Date.UTC(
    start.getFullYear(),
    start.getMonth(),
    start.getDate(),
  );
  const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  const diffDays = Math.round((endUtc - startUtc) / 86_400_000);
  return diffDays >= 0 ? diffDays : null;
}

export interface PricingSummary {
  subtotal: number;
  discount: number;
  netTotal: number;
  discountPercent: number;
  isDiscountExceedingPrice: boolean;
}

function parseNonNegativeNumber(raw: string | number | null | undefined): number {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : 0;
  }
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

/**
 * Calculates live subtotal, discount percentage, clamped net total, and
 * whether the discount exceeds the base price.
 */
export function computePricingSummary(
  priceRaw: string | number,
  discountRaw: string | number | null | undefined,
): PricingSummary {
  const subtotal = parseNonNegativeNumber(priceRaw);
  const discount = parseNonNegativeNumber(discountRaw);
  const isDiscountExceedingPrice = discount > subtotal;
  const netTotal = Math.max(0, subtotal - discount);
  const discountPercent =
    subtotal > 0 && discount > 0
      ? Math.min(100, Math.round((discount / subtotal) * 100))
      : 0;

  return {
    subtotal,
    discount,
    netTotal,
    discountPercent,
    isDiscountExceedingPrice,
  };
}

/**
 * Formats a numeric amount using `Intl.NumberFormat` with a safe fallback when
 * a non-ISO currency code is provided.
 */
export function formatCurrencyAmount(
  amount: number,
  currencyRaw: string | null | undefined,
  locale: string,
): string {
  const numeric = Number.isFinite(amount) ? amount : 0;
  const currency =
    typeof currencyRaw === "string" && /^[A-Za-z]{3}$/.test(currencyRaw.trim())
      ? currencyRaw.trim().toUpperCase()
      : "USD";

  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
    }).format(numeric);
  } catch {
    return `${numeric.toFixed(2)} ${currency}`;
  }
}

export const tenantApprovalFormSchema = z
  .object({
    planId: z.string().min(1, "selectPlanRequired"),
    clinicStatus: z.enum(["active", "trial"]),
    billingCycle: z.enum(BILLING_CYCLES),
    price: z.string(),
    discount: z.string(),
    currency: z.string().min(1),
    startDate: z.string().min(1, "startDateRequired"),
    endDate: z.string(),
    gracePeriodDays: z.string(),
    paymentStatus: z.enum(["succeeded", "pending"]),
    paymentReference: z.string(),
    notes: z.string(),
  })
  .superRefine((data, ctx) => {
    const priceTrimmed = data.price.trim();
    const priceNum = priceTrimmed === "" ? 0 : Number(priceTrimmed);
    const priceValid = Number.isFinite(priceNum) && priceNum >= 0;
    if (!priceValid) {
      ctx.addIssue({
        code: "custom",
        path: ["price"],
        message: "invalidPrice",
      });
    }

    const discountTrimmed = data.discount.trim();
    if (discountTrimmed !== "") {
      const discountNum = Number(discountTrimmed);
      if (!Number.isFinite(discountNum) || discountNum < 0) {
        ctx.addIssue({
          code: "custom",
          path: ["discount"],
          message: "invalidDiscount",
        });
      } else if (priceValid && discountNum > priceNum) {
        ctx.addIssue({
          code: "custom",
          path: ["discount"],
          message: "discountExceedsPrice",
        });
      }
    }

    const parsedStart = parseLocalDateInput(data.startDate);
    if (!parsedStart) {
      ctx.addIssue({
        code: "custom",
        path: ["startDate"],
        message: "startDateRequired",
      });
    }

    if (data.billingCycle !== "lifetime" && data.endDate.trim() !== "") {
      const parsedEnd = parseLocalDateInput(data.endDate);
      if (!parsedEnd || (parsedStart && parsedEnd.getTime() < parsedStart.getTime())) {
        ctx.addIssue({
          code: "custom",
          path: ["endDate"],
          message: "invalidEndDate",
        });
      }
    }

    const graceTrimmed = data.gracePeriodDays.trim();
    if (graceTrimmed !== "") {
      const graceNum = Number(graceTrimmed);
      if (
        !Number.isFinite(graceNum) ||
        !Number.isInteger(graceNum) ||
        graceNum < 0 ||
        graceNum > 365
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["gracePeriodDays"],
          message: "invalidGraceDays",
        });
      }
    }
  });

export type TenantApprovalFormValues = z.infer<typeof tenantApprovalFormSchema>;

export const tenantRejectionFormSchema = z.object({
  reason: z
    .string()
    .max(REJECTION_REASON_MAX_LENGTH, "rejectionReasonTooLong"),
});

export type TenantRejectionFormValues = z.infer<typeof tenantRejectionFormSchema>;
