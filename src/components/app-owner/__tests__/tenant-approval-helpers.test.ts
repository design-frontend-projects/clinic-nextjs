import { describe, expect, it } from "vitest";
import {
  REJECTION_REASON_MAX_LENGTH,
  computeAutoEndDate,
  computePricingSummary,
  computeSubscriptionDays,
  formatCurrencyAmount,
  formatLocalDateInput,
  parseLocalDateInput,
  tenantApprovalFormSchema,
  tenantRejectionFormSchema,
} from "@/components/app-owner/tenant-approval-helpers";

describe("tenant-approval-helpers date utilities", () => {
  it("formats and parses local YYYY-MM-DD dates without timezone drift", () => {
    const sample = new Date(2026, 11, 6, 23, 45, 0);
    const formatted = formatLocalDateInput(sample);
    expect(formatted).toBe("2026-12-06");

    const parsed = parseLocalDateInput(formatted);
    expect(parsed).toBeInstanceOf(Date);
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(11);
    expect(parsed?.getDate()).toBe(6);
  });

  it("returns undefined for malformed or nonexistent calendar dates", () => {
    expect(parseLocalDateInput("")).toBeUndefined();
    expect(parseLocalDateInput("2026-13-01")).toBeUndefined();
    expect(parseLocalDateInput("2026-02-30")).toBeUndefined();
    expect(parseLocalDateInput("06/12/2026")).toBeUndefined();
  });

  it("computes automatic end dates for every billing cycle", () => {
    expect(computeAutoEndDate("2026-12-06", "monthly")).toBe("2027-01-06");
    expect(computeAutoEndDate("2026-12-06", "quarterly")).toBe("2027-03-06");
    expect(computeAutoEndDate("2026-12-06", "semi_annual")).toBe("2027-06-06");
    expect(computeAutoEndDate("2026-12-06", "annual")).toBe("2027-12-06");
    expect(computeAutoEndDate("2026-12-06", "lifetime")).toBe("");
    expect(computeAutoEndDate("invalid", "monthly")).toBe("");
  });

  it("computes subscription duration in days and handles lifetime or inverted ranges", () => {
    expect(
      computeSubscriptionDays("2026-12-06", "2027-03-06", "quarterly"),
    ).toBe(90);
    expect(
      computeSubscriptionDays("2026-12-06", "2026-12-06", "monthly"),
    ).toBe(0);
    expect(
      computeSubscriptionDays("2026-12-06", "2026-12-01", "monthly"),
    ).toBeNull();
    expect(
      computeSubscriptionDays("2026-12-06", "2027-03-06", "lifetime"),
    ).toBeNull();
  });
});

describe("tenant-approval-helpers pricing utilities", () => {
  it("calculates subtotal, discount, discountPercent, and netTotal", () => {
    expect(computePricingSummary("900", "180")).toEqual({
      subtotal: 900,
      discount: 180,
      netTotal: 720,
      discountPercent: 20,
      isDiscountExceedingPrice: false,
    });

    expect(computePricingSummary("900", "")).toEqual({
      subtotal: 900,
      discount: 0,
      netTotal: 900,
      discountPercent: 0,
      isDiscountExceedingPrice: false,
    });
  });

  it("clamps netTotal at 0 and flags when discount exceeds price", () => {
    expect(computePricingSummary("500", "750")).toEqual({
      subtotal: 500,
      discount: 750,
      netTotal: 0,
      discountPercent: 100,
      isDiscountExceedingPrice: true,
    });
  });

  it("formats currency safely even when currency code is malformed", () => {
    expect(formatCurrencyAmount(900, "USD", "en-US")).toContain("900");
    expect(formatCurrencyAmount(900, "BAD_CODE", "en-US")).toContain("900.00");
  });
});

describe("tenant-approval-helpers Zod schemas", () => {
  const validApprovalPayload = {
    planId: "plan-pro",
    clinicStatus: "active" as const,
    billingCycle: "quarterly" as const,
    price: "900",
    discount: "100",
    currency: "USD",
    startDate: "2026-12-06",
    endDate: "2027-03-06",
    gracePeriodDays: "7",
    paymentStatus: "succeeded" as const,
    paymentReference: "TX-123",
    notes: "Verified receipt",
  };

  it("accepts a valid approval payload", () => {
    const result = tenantApprovalFormSchema.safeParse(validApprovalPayload);
    expect(result.success).toBe(true);
  });

  it("rejects discount exceeding price, inverted dates, and invalid grace period", () => {
    const discountTooHigh = tenantApprovalFormSchema.safeParse({
      ...validApprovalPayload,
      discount: "1200",
    });
    expect(discountTooHigh.success).toBe(false);
    if (!discountTooHigh.success) {
      expect(discountTooHigh.error.issues[0]?.message).toBe(
        "discountExceedsPrice",
      );
    }

    const invertedDates = tenantApprovalFormSchema.safeParse({
      ...validApprovalPayload,
      endDate: "2026-12-01",
    });
    expect(invertedDates.success).toBe(false);
    if (!invertedDates.success) {
      expect(invertedDates.error.issues[0]?.message).toBe("invalidEndDate");
    }

    const graceTooHigh = tenantApprovalFormSchema.safeParse({
      ...validApprovalPayload,
      gracePeriodDays: "400",
    });
    expect(graceTooHigh.success).toBe(false);
    if (!graceTooHigh.success) {
      expect(graceTooHigh.error.issues[0]?.message).toBe("invalidGraceDays");
    }
  });

  it("allows empty/inverted endDate when billingCycle is lifetime", () => {
    const result = tenantApprovalFormSchema.safeParse({
      ...validApprovalPayload,
      billingCycle: "lifetime",
      endDate: "",
    });
    expect(result.success).toBe(true);
  });

  it("enforces REJECTION_REASON_MAX_LENGTH on rejection form", () => {
    expect(
      tenantRejectionFormSchema.safeParse({ reason: "" }).success,
    ).toBe(true);

    const tooLong = tenantRejectionFormSchema.safeParse({
      reason: "a".repeat(REJECTION_REASON_MAX_LENGTH + 1),
    });
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) {
      expect(tooLong.error.issues[0]?.message).toBe("rejectionReasonTooLong");
    }
  });
});
