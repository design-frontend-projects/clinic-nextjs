"use server";

import { computeInvoiceAnalytics } from "@/lib/billing-analytics";
import {
  buildInvoicePrismaWhere,
  MAX_ANALYTICS_INVOICES,
  MAX_TABLE_INVOICES,
  querySerializedInvoices,
  requireInvoiceAnalyticsContext,
} from "@/lib/billing-analytics-server";
import {
  invoiceFilterSchema,
  type BillingPageMode,
  type InvoiceAnalyticsFilterOptions,
  type InvoiceAnalyticsResponse,
  type InvoiceFilterInput,
} from "@/types/billing-analytics.types";

export async function getInvoiceAnalyticsAction(
  rawFilters: Partial<InvoiceFilterInput> = {},
): Promise<InvoiceAnalyticsResponse> {
  const filters = invoiceFilterSchema.parse(rawFilters);
  const { tenant, clinicId, db, enforceBranchId, readOnly } =
    await requireInvoiceAnalyticsContext(filters.mode);

  const where = buildInvoicePrismaWhere(
    clinicId,
    tenant.profileId,
    filters,
    enforceBranchId,
  );
  const allRows = await querySerializedInvoices(
    db,
    where,
    MAX_ANALYTICS_INVOICES,
  );

  const analytics = computeInvoiceAnalytics(allRows, filters);
  const invoices = allRows.slice(0, MAX_TABLE_INVOICES);

  return {
    ...analytics,
    invoices,
    totalMatchingCount: allRows.length,
    tableTruncated: allRows.length > MAX_TABLE_INVOICES,
    readOnly,
    branchScoped: Boolean(enforceBranchId),
  };
}

export async function getInvoiceFilterOptionsAction(
  mode: BillingPageMode = "admin",
): Promise<InvoiceAnalyticsFilterOptions> {
  const { clinicId, db, enforceBranchId, readOnly } =
    await requireInvoiceAnalyticsContext(mode);

  const [branches, creators, insuranceProviders] = await Promise.all([
    enforceBranchId
      ? Promise.resolve([])
      : db.branches.findMany({
          where: { clinic_id: clinicId, status: "active" },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
    db.profiles.findMany({
      where: {
        clinic_id: clinicId,
        status: "active",
        role: { in: ["owner", "admin", "doctor"] },
        ...(enforceBranchId ? { branch_id: enforceBranchId } : {}),
      },
      select: { id: true, full_name: true, role: true },
      orderBy: { full_name: "asc" },
    }),
    db.insurance_providers.findMany({
      where: { clinic_id: clinicId, deleted_at: null, is_active: true },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  return {
    branches,
    creators: creators.map((c) => ({
      id: c.id,
      full_name: c.full_name || "Unknown",
      role: c.role,
    })),
    insuranceProviders,
    branchScoped: Boolean(enforceBranchId),
    readOnly,
  };
}
