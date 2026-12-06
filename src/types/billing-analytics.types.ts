import { z } from "zod";
import {
  billingItemCategoryEnum,
  paymentMethodEnum,
  type BillingItemCategory,
  type InvoiceListRow,
  type PaymentMethod,
} from "@/types/billing.types";

export const BILLING_PAGE_MODES = ["admin", "doctor", "staff"] as const;
export const billingPageModeEnum = z.enum(BILLING_PAGE_MODES);
export type BillingPageMode = z.infer<typeof billingPageModeEnum>;

export const INVOICE_DATE_PRESETS = [
  "today",
  "last_7_days",
  "this_month",
  "last_month",
  "this_quarter",
  "this_year",
  "all",
  "custom",
] as const;
export const invoiceDatePresetEnum = z.enum(INVOICE_DATE_PRESETS);
export type InvoiceDatePreset = z.infer<typeof invoiceDatePresetEnum>;

export const INVOICE_STATUSES = [
  "draft",
  "issued",
  "paid",
  "cancelled",
] as const;
export const invoiceStatusEnum = z.enum(INVOICE_STATUSES);
export type InvoiceStatusValue = z.infer<typeof invoiceStatusEnum>;

export const INSURANCE_FILTER_MODES = ["all", "insured", "self_pay"] as const;
export const insuranceFilterModeEnum = z.enum(INSURANCE_FILTER_MODES);
export type InsuranceFilterMode = z.infer<typeof insuranceFilterModeEnum>;

export const INVOICE_GROUP_BY_DIMENSIONS = [
  "day",
  "week",
  "month",
  "doctor",
  "category",
  "payment_method",
  "insurance_provider",
  "status",
  "branch",
] as const;
export const invoiceGroupByEnum = z.enum(INVOICE_GROUP_BY_DIMENSIONS);
export type InvoiceGroupByDimension = z.infer<typeof invoiceGroupByEnum>;

export const INVOICE_AGGREGATION_METRICS = [
  "count",
  "gross",
  "insurance",
  "net",
  "paid",
  "outstanding",
  "average",
  "collection_rate",
] as const;
export const invoiceAggregationMetricEnum = z.enum(INVOICE_AGGREGATION_METRICS);
export type InvoiceAggregationMetric = z.infer<
  typeof invoiceAggregationMetricEnum
>;

export const invoiceFilterSchema = z.object({
  mode: billingPageModeEnum.default("admin"),
  search: z.string().trim().max(200).default(""),
  datePreset: invoiceDatePresetEnum.default("this_month"),
  dateFrom: z.string().nullable().optional(),
  dateTo: z.string().nullable().optional(),
  statuses: z.array(invoiceStatusEnum).default([]),
  paymentMethods: z.array(paymentMethodEnum).default([]),
  categories: z.array(billingItemCategoryEnum).default([]),
  insuranceMode: insuranceFilterModeEnum.default("all"),
  insuranceProviderId: z.string().uuid().nullable().optional(),
  creatorId: z.string().uuid().nullable().optional(),
  onlyMine: z.boolean().default(false),
  branchId: z.string().uuid().nullable().optional(),
  minAmount: z.number().min(0).nullable().optional(),
  maxAmount: z.number().min(0).nullable().optional(),
  groupBy: invoiceGroupByEnum.default("day"),
});

export type InvoiceFilterInput = z.infer<typeof invoiceFilterSchema>;

export const invoiceExportRequestSchema = invoiceFilterSchema.extend({
  metrics: z
    .array(invoiceAggregationMetricEnum)
    .min(1)
    .default([...INVOICE_AGGREGATION_METRICS]),
  locale: z.enum(["en", "ar"]).default("en"),
  includeLineItems: z.boolean().default(true),
});

export type InvoiceExportRequest = z.infer<typeof invoiceExportRequestSchema>;

export interface InvoiceKpiSummary {
  totalInvoices: number;
  activeInvoices: number;
  cancelledCount: number;
  draftCount: number;
  issuedCount: number;
  paidCount: number;
  unpaidCount: number;
  totalGross: number;
  totalInsurance: number;
  totalNet: number;
  totalPaid: number;
  totalOutstanding: number;
  averageInvoice: number;
  collectionRate: number;
}

export interface InvoiceTrendPoint {
  key: string;
  label: string;
  gross: number;
  net: number;
  paid: number;
  outstanding: number;
  count: number;
}

export interface InvoiceBreakdownSlice {
  key: string;
  label: string;
  amount: number;
  count: number;
  share: number;
}

export interface InvoiceCategorySlice {
  category: BillingItemCategory;
  gross: number;
  net: number;
  paid: number;
  count: number;
}

export interface InvoiceGroupedRow {
  key: string;
  label: string;
  labelKind?: "raw" | "status" | "category" | "payment_method" | "unassigned" | "self_pay" | "unpaid";
  count: number;
  gross: number;
  insurance: number;
  net: number;
  paid: number;
  outstanding: number;
  average: number;
  collectionRate: number;
}

export interface InvoiceAnalyticsFilterOptions {
  branches: Array<{ id: string; name: string }>;
  creators: Array<{ id: string; full_name: string; role: string | null }>;
  insuranceProviders: Array<{ id: string; name: string }>;
  branchScoped: boolean;
  readOnly: boolean;
}

export interface InvoiceAnalyticsResponse {
  kpis: InvoiceKpiSummary;
  trendGranularity: "day" | "week" | "month";
  trendSeries: InvoiceTrendPoint[];
  statusBreakdown: InvoiceBreakdownSlice[];
  paymentMethodBreakdown: InvoiceBreakdownSlice[];
  categoryBreakdown: InvoiceCategorySlice[];
  groupedRows: InvoiceGroupedRow[];
  groupedTotals: InvoiceGroupedRow;
  invoices: InvoiceListRow[];
  totalMatchingCount: number;
  tableTruncated: boolean;
  cancelledExcludedByDefault: boolean;
  readOnly: boolean;
  branchScoped: boolean;
}

export type InvoiceDonutMode = "status" | "payment_method";
export type { BillingItemCategory, PaymentMethod };
