import ExcelJS from "exceljs";
import { format } from "date-fns";
import type { TenantCurrencyInfo } from "@/lib/currency";
import { computeInvoiceFinancials } from "@/lib/billing-analytics";
import type { InvoiceListRow } from "@/types/billing.types";
import type {
  InvoiceAggregationMetric,
  InvoiceAnalyticsResponse,
  InvoiceGroupByDimension,
  InvoiceGroupedRow,
} from "@/types/billing-analytics.types";

export interface BillingExcelLabels {
  sheets: {
    summary: string;
    aggregations: string;
    invoices: string;
    lineItems: string;
  };
  summary: {
    title: string;
    clinic: string;
    branch: string;
    generatedAt: string;
    filtersApplied: string;
    metricCol: string;
    valueCol: string;
    totalMatchingInvoices: string;
    activeInvoices: string;
    cancelledExcluded: string;
    grossBilled: string;
    insuranceCovered: string;
    netPayable: string;
    collected: string;
    outstanding: string;
    averageInvoice: string;
    collectionRate: string;
  };
  metrics: Record<InvoiceAggregationMetric, string>;
  groupByLabel: string;
  totalsRow: string;
  statuses: Record<string, string>;
  categories: Record<string, string>;
  paymentMethods: Record<string, string>;
  unassigned: string;
  selfPay: string;
  unpaid: string;
  walkIn: string;
  invoiceCols: {
    invoiceNumber: string;
    date: string;
    patient: string;
    phone: string;
    doctor: string;
    branch: string;
    status: string;
    paymentMethods: string;
    insuranceProvider: string;
    gross: string;
    insurance: string;
    netPayable: string;
    paid: string;
    balanceDue: string;
  };
  lineItemCols: {
    invoiceNumber: string;
    date: string;
    patient: string;
    category: string;
    description: string;
    quantity: string;
    unitPrice: string;
    totalPrice: string;
  };
}

export interface BuildBillingExcelParams {
  clinicName: string;
  branchName?: string | null;
  generatedAt?: Date;
  locale: "en" | "ar";
  currency: TenantCurrencyInfo;
  filtersSummary: string;
  groupBy: InvoiceGroupByDimension;
  selectedMetrics: InvoiceAggregationMetric[];
  analytics: Pick<
    InvoiceAnalyticsResponse,
    "kpis" | "groupedRows" | "groupedTotals"
  >;
  invoices: InvoiceListRow[];
  includeLineItems?: boolean;
  labels: BillingExcelLabels;
}

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function sanitizeExcelString(
  value: string | null | undefined,
): string {
  if (!value) return "";
  const str = String(value);
  return FORMULA_PREFIX_REGEX.test(str) ? `'${str}` : str;
}

export function buildCurrencyNumFmt(
  currency: TenantCurrencyInfo,
  locale: "en" | "ar",
): string {
  const digits = Math.max(0, Math.min(4, currency.decimal_digits ?? 2));
  const decimals = digits > 0 ? `.${"0".repeat(digits)}` : "";
  const base = `#,##0${decimals}`;
  const rawSymbol =
    locale === "ar" && currency.symbol_ar
      ? currency.symbol_ar
      : currency.symbol;
  const escapedSymbol = rawSymbol.replace(/"/g, "");
  if (!escapedSymbol) return base;
  return currency.symbol_position === "after"
    ? `${base}" ${escapedSymbol}"`
    : `"${escapedSymbol}"${base}`;
}

function styleHeaderRow(row: ExcelJS.Row): void {
  row.font = { bold: true, size: 11, color: { argb: "FF0F172A" } };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFF1F5F9" },
  };
  row.alignment = { vertical: "middle" };
  row.height = 24;
  row.eachCell((cell) => {
    cell.border = {
      bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
    };
  });
}

function applyColumnWidths(
  worksheet: ExcelJS.Worksheet,
  minWidth = 12,
  maxWidth = 42,
): void {
  worksheet.columns.forEach((col) => {
    let longest = minWidth;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const val = cell.value;
      const text =
        val === null || val === undefined
          ? ""
          : typeof val === "object" && "richText" in val
            ? val.richText.map((r) => r.text).join("")
            : String(val);
      if (text.length + 3 > longest) {
        longest = text.length + 3;
      }
    });
    col.width = Math.min(maxWidth, longest);
  });
}

function resolveGroupedLabel(
  row: InvoiceGroupedRow,
  labels: BillingExcelLabels,
): string {
  if (row.labelKind === "status") return labels.statuses[row.key] ?? row.label;
  if (row.labelKind === "category")
    return labels.categories[row.key] ?? row.label;
  if (row.labelKind === "payment_method")
    return labels.paymentMethods[row.key] ?? row.label;
  if (row.labelKind === "unassigned") return labels.unassigned;
  if (row.labelKind === "self_pay") return labels.selfPay;
  if (row.labelKind === "unpaid") return labels.unpaid;
  return row.label;
}

function metricValueForRow(
  row: InvoiceGroupedRow,
  metric: InvoiceAggregationMetric,
): number {
  switch (metric) {
    case "count":
      return row.count;
    case "gross":
      return row.gross;
    case "insurance":
      return row.insurance;
    case "net":
      return row.net;
    case "paid":
      return row.paid;
    case "outstanding":
      return row.outstanding;
    case "average":
      return row.average;
    case "collection_rate":
      return row.collectionRate / 100;
  }
}

export async function buildBillingExcelBuffer(
  params: BuildBillingExcelParams,
): Promise<Buffer> {
  const {
    clinicName,
    branchName,
    generatedAt = new Date(),
    locale,
    currency,
    filtersSummary,
    selectedMetrics,
    analytics,
    invoices,
    includeLineItems = true,
    labels,
  } = params;

  const isRtl = locale === "ar";
  const currencyFmt = buildCurrencyNumFmt(currency, locale);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = sanitizeExcelString(clinicName);
  workbook.created = generatedAt;

  // -------------------------------------------------------------------------
  // Sheet 1: Summary
  // -------------------------------------------------------------------------
  const summarySheet = workbook.addWorksheet(labels.sheets.summary, {
    views: [{ state: "frozen", ySplit: 6, rightToLeft: isRtl }],
  });

  const titleRow = summarySheet.addRow([sanitizeExcelString(labels.summary.title)]);
  titleRow.font = { bold: true, size: 14 };
  summarySheet.addRow([
    labels.summary.clinic,
    sanitizeExcelString(clinicName),
  ]);
  summarySheet.addRow([
    labels.summary.branch,
    sanitizeExcelString(branchName || labels.unassigned),
  ]);
  summarySheet.addRow([
    labels.summary.generatedAt,
    format(generatedAt, "yyyy-MM-dd HH:mm"),
  ]);
  summarySheet.addRow([
    labels.summary.filtersApplied,
    sanitizeExcelString(filtersSummary),
  ]);

  const kpiHeaderRow = summarySheet.addRow([
    labels.summary.metricCol,
    labels.summary.valueCol,
  ]);
  styleHeaderRow(kpiHeaderRow);

  const { kpis } = analytics;
  const kpiRows: Array<{ label: string; value: number; numFmt?: string }> = [
    { label: labels.summary.totalMatchingInvoices, value: kpis.totalInvoices, numFmt: "#,##0" },
    { label: labels.summary.activeInvoices, value: kpis.activeInvoices, numFmt: "#,##0" },
    { label: labels.summary.cancelledExcluded, value: kpis.cancelledCount, numFmt: "#,##0" },
    { label: labels.summary.grossBilled, value: kpis.totalGross, numFmt: currencyFmt },
    { label: labels.summary.insuranceCovered, value: kpis.totalInsurance, numFmt: currencyFmt },
    { label: labels.summary.netPayable, value: kpis.totalNet, numFmt: currencyFmt },
    { label: labels.summary.collected, value: kpis.totalPaid, numFmt: currencyFmt },
    { label: labels.summary.outstanding, value: kpis.totalOutstanding, numFmt: currencyFmt },
    { label: labels.summary.averageInvoice, value: kpis.averageInvoice, numFmt: currencyFmt },
    { label: labels.summary.collectionRate, value: kpis.collectionRate / 100, numFmt: "0.0%" },
  ];

  for (const item of kpiRows) {
    const r = summarySheet.addRow([item.label, item.value]);
    const valCell = r.getCell(2);
    if (item.numFmt) valCell.numFmt = item.numFmt;
  }
  applyColumnWidths(summarySheet, 18, 52);

  // -------------------------------------------------------------------------
  // Sheet 2: Aggregations
  // -------------------------------------------------------------------------
  const aggSheet = workbook.addWorksheet(labels.sheets.aggregations, {
    views: [{ state: "frozen", ySplit: 1, rightToLeft: isRtl }],
  });

  const aggHeaders = [
    labels.groupByLabel,
    ...selectedMetrics.map((m) => labels.metrics[m]),
  ];
  const aggHeaderRow = aggSheet.addRow(aggHeaders);
  styleHeaderRow(aggHeaderRow);

  const applyMetricFormat = (
    row: ExcelJS.Row,
    metrics: InvoiceAggregationMetric[],
  ) => {
    metrics.forEach((metric, idx) => {
      const cell = row.getCell(idx + 2);
      if (metric === "count") {
        cell.numFmt = "#,##0";
      } else if (metric === "collection_rate") {
        cell.numFmt = "0.0%";
      } else {
        cell.numFmt = currencyFmt;
      }
    });
  };

  for (const groupRow of analytics.groupedRows) {
    const r = aggSheet.addRow([
      sanitizeExcelString(resolveGroupedLabel(groupRow, labels)),
      ...selectedMetrics.map((m) => metricValueForRow(groupRow, m)),
    ]);
    applyMetricFormat(r, selectedMetrics);
  }

  const totalAggRow = aggSheet.addRow([
    labels.totalsRow,
    ...selectedMetrics.map((m) => metricValueForRow(analytics.groupedTotals, m)),
  ]);
  totalAggRow.font = { bold: true };
  totalAggRow.eachCell((cell) => {
    cell.border = {
      top: { style: "thin", color: { argb: "FF94A3B8" } },
      bottom: { style: "double", color: { argb: "FF0F172A" } },
    };
  });
  applyMetricFormat(totalAggRow, selectedMetrics);
  applyColumnWidths(aggSheet);

  // -------------------------------------------------------------------------
  // Sheet 3: Invoices
  // -------------------------------------------------------------------------
  const invSheet = workbook.addWorksheet(labels.sheets.invoices, {
    views: [{ state: "frozen", ySplit: 1, rightToLeft: isRtl }],
  });

  const invHeaderRow = invSheet.addRow([
    labels.invoiceCols.invoiceNumber,
    labels.invoiceCols.date,
    labels.invoiceCols.patient,
    labels.invoiceCols.phone,
    labels.invoiceCols.doctor,
    labels.invoiceCols.branch,
    labels.invoiceCols.status,
    labels.invoiceCols.paymentMethods,
    labels.invoiceCols.insuranceProvider,
    labels.invoiceCols.gross,
    labels.invoiceCols.insurance,
    labels.invoiceCols.netPayable,
    labels.invoiceCols.paid,
    labels.invoiceCols.balanceDue,
  ]);
  styleHeaderRow(invHeaderRow);

  for (const inv of invoices) {
    const fin = computeInvoiceFinancials(inv);
    const patientName = inv.patients
      ? `${inv.patients.first_name ?? ""} ${inv.patients.last_name ?? ""}`.trim() ||
        labels.walkIn
      : labels.walkIn;
    const paidMethods = Array.from(
      new Set(
        inv.payments
          .filter((p) => p.status === "paid" && p.payment_method)
          .map((p) => labels.paymentMethods[p.payment_method!] ?? p.payment_method!),
      ),
    ).join(", ");
    const insuranceProvider =
      inv.insurance_claims[0]?.patient_insurances?.insurance_providers?.name ??
      labels.selfPay;

    const r = invSheet.addRow([
      sanitizeExcelString(
        inv.invoice_number || inv.id.slice(0, 8).toUpperCase(),
      ),
      format(new Date(inv.created_at), "yyyy-MM-dd"),
      sanitizeExcelString(patientName),
      sanitizeExcelString(inv.patients?.phone || ""),
      sanitizeExcelString(inv.creator?.full_name || labels.unassigned),
      sanitizeExcelString(inv.branch?.name || labels.unassigned),
      sanitizeExcelString(labels.statuses[inv.status] ?? inv.status),
      sanitizeExcelString(paidMethods || labels.unpaid),
      sanitizeExcelString(insuranceProvider),
      fin.gross,
      fin.insurance,
      fin.net,
      fin.paid,
      fin.outstanding,
    ]);

    for (let colIdx = 10; colIdx <= 14; colIdx += 1) {
      r.getCell(colIdx).numFmt = currencyFmt;
    }
  }
  applyColumnWidths(invSheet);

  // -------------------------------------------------------------------------
  // Sheet 4: Line Items
  // -------------------------------------------------------------------------
  if (includeLineItems) {
    const itemsSheet = workbook.addWorksheet(labels.sheets.lineItems, {
      views: [{ state: "frozen", ySplit: 1, rightToLeft: isRtl }],
    });

    const itemsHeaderRow = itemsSheet.addRow([
      labels.lineItemCols.invoiceNumber,
      labels.lineItemCols.date,
      labels.lineItemCols.patient,
      labels.lineItemCols.category,
      labels.lineItemCols.description,
      labels.lineItemCols.quantity,
      labels.lineItemCols.unitPrice,
      labels.lineItemCols.totalPrice,
    ]);
    styleHeaderRow(itemsHeaderRow);

    for (const inv of invoices) {
      const invNum =
        inv.invoice_number || inv.id.slice(0, 8).toUpperCase();
      const dateStr = format(new Date(inv.created_at), "yyyy-MM-dd");
      const patientName = inv.patients
        ? `${inv.patients.first_name ?? ""} ${inv.patients.last_name ?? ""}`.trim() ||
          labels.walkIn
        : labels.walkIn;

      for (const item of inv.invoice_items) {
        const qty = Number(item.quantity ?? 1);
        const unitPrice = Number(item.unit_price ?? 0);
        const totalPrice =
          item.total_price !== null && item.total_price !== undefined
            ? Number(item.total_price)
            : qty * unitPrice;

        const r = itemsSheet.addRow([
          sanitizeExcelString(invNum),
          dateStr,
          sanitizeExcelString(patientName),
          sanitizeExcelString(labels.categories[item.category] ?? item.category),
          sanitizeExcelString(item.description || ""),
          qty,
          unitPrice,
          totalPrice,
        ]);
        r.getCell(6).numFmt = "#,##0";
        r.getCell(7).numFmt = currencyFmt;
        r.getCell(8).numFmt = currencyFmt;
      }
    }
    applyColumnWidths(itemsSheet);
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
