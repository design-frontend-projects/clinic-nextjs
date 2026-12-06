import { NextResponse, type NextRequest } from "next/server";
import { format } from "date-fns";
import enMessages from "@/messages/en.json";
import arMessages from "@/messages/ar.json";
import { DEFAULT_TENANT_CURRENCY } from "@/lib/currency";
import { computeInvoiceAnalytics } from "@/lib/billing-analytics";
import {
  buildInvoicePrismaWhere,
  MAX_ANALYTICS_INVOICES,
  querySerializedInvoices,
  requireInvoiceAnalyticsContext,
} from "@/lib/billing-analytics-server";
import {
  buildBillingExcelBuffer,
  type BillingExcelLabels,
} from "@/lib/billing-excel";
import { invoiceExportRequestSchema } from "@/types/billing-analytics.types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function buildLabelsFromMessages(
  locale: "en" | "ar",
  groupBy: string,
): BillingExcelLabels {
  const msg = locale === "ar" ? arMessages : enMessages;
  const billing = msg.admin.billing;
  const exp = billing.export;
  const agg = billing.aggregations;
  const filters = billing.filters;

  return {
    sheets: {
      summary: exp.sheetSummary,
      aggregations: exp.sheetAggregations,
      invoices: exp.sheetInvoices,
      lineItems: exp.sheetLineItems,
    },
    summary: {
      title: exp.reportTitle,
      clinic: exp.clinicLabel,
      branch: exp.branchLabel,
      generatedAt: exp.generatedAtLabel,
      filtersApplied: exp.filtersLabel,
      metricCol: exp.metricCol,
      valueCol: exp.valueCol,
      totalMatchingInvoices: exp.totalMatchingInvoices,
      activeInvoices: exp.activeInvoices,
      cancelledExcluded: exp.cancelledExcluded,
      grossBilled: billing.analytics.kpiGross,
      insuranceCovered: billing.analytics.kpiInsurance,
      netPayable: agg.metricNet,
      collected: billing.analytics.kpiCollected,
      outstanding: billing.analytics.kpiOutstanding,
      averageInvoice: billing.analytics.kpiAverage,
      collectionRate: agg.metricCollectionRate,
    },
    metrics: {
      count: agg.metricCount,
      gross: agg.metricGross,
      insurance: agg.metricInsurance,
      net: agg.metricNet,
      paid: agg.metricPaid,
      outstanding: agg.metricOutstanding,
      average: agg.metricAverage,
      collection_rate: agg.metricCollectionRate,
    },
    groupByLabel:
      agg.dimensions[groupBy as keyof typeof agg.dimensions] ??
      agg.groupByLabel,
    totalsRow: agg.totalsRow,
    statuses: {
      draft: filters.statusDraft,
      issued: filters.statusIssued,
      paid: filters.statusPaid,
      cancelled: filters.statusCancelled,
    },
    categories: {
      consultation: billing.categories.consultation,
      lab: billing.categories.lab,
      pharmacy: billing.categories.pharmacy,
      prescription: billing.categories.prescription,
      procedure: billing.categories.procedure,
      other: billing.categories.other,
    },
    paymentMethods: {
      cash: billing.paymentMethods.cash,
      card: billing.paymentMethods.card,
      bank_transfer: billing.paymentMethods.bank_transfer,
      insurance: billing.paymentMethods.insurance,
      other: billing.paymentMethods.other,
    },
    unassigned: agg.unassigned,
    selfPay: agg.selfPay,
    unpaid: billing.charts.unpaid,
    walkIn: billing.table.walkIn,
    invoiceCols: {
      invoiceNumber: exp.colInvoiceNumber,
      date: billing.table.date,
      patient: billing.table.patient,
      phone: exp.colPhone,
      doctor: exp.colDoctor,
      branch: exp.colBranch,
      status: billing.table.status,
      paymentMethods: exp.colPaymentMethods,
      insuranceProvider: billing.table.insurance,
      gross: billing.analytics.kpiGross,
      insurance: billing.table.insurance,
      netPayable: billing.table.patientPays,
      paid: billing.table.paid,
      balanceDue: exp.colBalanceDue,
    },
    lineItemCols: {
      invoiceNumber: exp.colInvoiceNumber,
      date: billing.table.date,
      patient: billing.table.patient,
      category: billing.catalog.colCategory,
      description: billing.print.colDescription,
      quantity: billing.print.colQty,
      unitPrice: billing.print.colUnitPrice,
      totalPrice: billing.print.colTotal,
    },
  };
}

function buildFilterSummaryText(
  locale: "en" | "ar",
  data: ReturnType<typeof invoiceExportRequestSchema.parse>,
): string {
  const msg = locale === "ar" ? arMessages : enMessages;
  const f = msg.admin.billing.filters;
  const parts: string[] = [];

  const presetLabel =
    f.presets[data.datePreset as keyof typeof f.presets] ?? data.datePreset;
  parts.push(`${f.dateRange}: ${presetLabel}`);

  if (data.statuses.length > 0) {
    parts.push(`${f.status}: ${data.statuses.join(", ")}`);
  }
  if (data.paymentMethods.length > 0) {
    parts.push(`${f.paymentMethod}: ${data.paymentMethods.join(", ")}`);
  }
  if (data.categories.length > 0) {
    parts.push(`${f.category}: ${data.categories.join(", ")}`);
  }
  if (data.insuranceMode !== "all") {
    parts.push(`${f.insurance}: ${data.insuranceMode}`);
  }
  if (data.onlyMine) {
    parts.push(f.myInvoices);
  }
  if (data.search) {
    parts.push(`"${data.search}"`);
  }
  return parts.join(" | ");
}

export async function POST(request: NextRequest) {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = invoiceExportRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid export payload" },
        { status: 400 },
      );
    }

    const filters = parsed.data;
    const context = await requireInvoiceAnalyticsContext(filters.mode);
    const where = buildInvoicePrismaWhere(
      context.clinicId,
      context.tenant.profileId,
      filters,
      context.enforceBranchId,
    );

    const invoices = await querySerializedInvoices(
      context.db,
      where,
      MAX_ANALYTICS_INVOICES,
    );
    const analytics = computeInvoiceAnalytics(invoices, filters);
    const labels = buildLabelsFromMessages(filters.locale, filters.groupBy);
    const now = new Date();

    const buffer = await buildBillingExcelBuffer({
      clinicName: context.tenant.clinicName || "Clinic",
      branchName: context.tenant.branchName,
      generatedAt: now,
      locale: filters.locale,
      currency: context.tenant.currency ?? DEFAULT_TENANT_CURRENCY,
      filtersSummary: buildFilterSummaryText(filters.locale, filters),
      groupBy: filters.groupBy,
      selectedMetrics: filters.metrics,
      analytics,
      invoices,
      includeLineItems: filters.includeLineItems,
      labels,
    });

    const filename = `invoices-report-${format(now, "yyyy-MM-dd")}.xlsx`;
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Export failed";
    const status = message.toLowerCase().includes("forbidden")
      ? 403
      : message.toLowerCase().includes("unauthorized")
        ? 401
        : 500;
    return NextResponse.json(
      { error: message },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
