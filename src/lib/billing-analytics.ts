import {
  differenceInCalendarDays,
  endOfDay,
  endOfMonth,
  endOfQuarter,
  endOfYear,
  format,
  isValid,
  parseISO,
  startOfDay,
  startOfMonth,
  startOfQuarter,
  startOfWeek,
  startOfYear,
  subDays,
  subMonths,
} from "date-fns";
import type { BillingItemCategory, InvoiceListRow } from "@/types/billing.types";
import type {
  InvoiceAnalyticsResponse,
  InvoiceBreakdownSlice,
  InvoiceCategorySlice,
  InvoiceDatePreset,
  InvoiceFilterInput,
  InvoiceGroupedRow,
  InvoiceGroupByDimension,
  InvoiceKpiSummary,
  InvoiceStatusValue,
  InvoiceTrendPoint,
} from "@/types/billing-analytics.types";

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function parseDateInput(value?: string | null): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = parseISO(trimmed);
  if (isValid(parsed)) return parsed;
  const fallback = new Date(trimmed);
  return isValid(fallback) ? fallback : null;
}

export function resolveDatePresetRange(
  preset: InvoiceDatePreset,
  dateFrom?: string | null,
  dateTo?: string | null,
  now: Date = new Date(),
): { start: Date | null; end: Date | null } {
  switch (preset) {
    case "today":
      return { start: startOfDay(now), end: endOfDay(now) };
    case "last_7_days":
      return { start: startOfDay(subDays(now, 6)), end: endOfDay(now) };
    case "this_month":
      return { start: startOfMonth(now), end: endOfMonth(now) };
    case "last_month": {
      const prev = subMonths(now, 1);
      return { start: startOfMonth(prev), end: endOfMonth(prev) };
    }
    case "this_quarter":
      return { start: startOfQuarter(now), end: endOfQuarter(now) };
    case "this_year":
      return { start: startOfYear(now), end: endOfYear(now) };
    case "all":
      return { start: null, end: null };
    case "custom": {
      const from = parseDateInput(dateFrom);
      const to = parseDateInput(dateTo);
      return {
        start: from ? startOfDay(from) : null,
        end: to ? endOfDay(to) : null,
      };
    }
  }
}

export interface InvoiceFinancials {
  gross: number;
  insurance: number;
  net: number;
  paid: number;
  outstanding: number;
  overpayment: number;
}

export function computeInvoiceFinancials(row: InvoiceListRow): InvoiceFinancials {
  const gross = round2(Number(row.total_amount ?? 0));
  const insurance = round2(
    row.insurance_claims.reduce(
      (sum, claim) => sum + Number(claim.claim_amount ?? 0),
      0,
    ),
  );
  const net = round2(Math.max(0, gross - insurance));
  const paid = round2(
    row.payments
      .filter((p) => p.status === "paid")
      .reduce((sum, p) => sum + Number(p.amount ?? 0), 0),
  );
  const outstanding = round2(Math.max(0, net - paid));
  const overpayment = round2(Math.max(0, paid - net));
  return { gross, insurance, net, paid, outstanding, overpayment };
}

export function shouldExcludeCancelledFromTotals(
  statuses: InvoiceStatusValue[],
): boolean {
  return !statuses.includes("cancelled");
}

function getBucketForDate(
  date: Date,
  granularity: "day" | "week" | "month",
): { key: string; label: string } {
  if (granularity === "day") {
    return {
      key: format(date, "yyyy-MM-dd"),
      label: format(date, "MMM d"),
    };
  }
  if (granularity === "week") {
    const weekStart = startOfWeek(date, { weekStartsOn: 1 });
    return {
      key: format(weekStart, "yyyy-MM-dd"),
      label: format(weekStart, "MMM d"),
    };
  }
  return {
    key: format(date, "yyyy-MM"),
    label: format(date, "MMM yyyy"),
  };
}

function resolveTrendGranularity(
  rows: InvoiceListRow[],
  filters: Pick<InvoiceFilterInput, "datePreset" | "dateFrom" | "dateTo">,
  now: Date,
): "day" | "week" | "month" {
  const { start, end } = resolveDatePresetRange(
    filters.datePreset,
    filters.dateFrom,
    filters.dateTo,
    now,
  );
  let minDate = start;
  let maxDate = end;

  if (!minDate || !maxDate) {
    for (const row of rows) {
      const d = new Date(row.created_at);
      if (!isValid(d)) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
  }

  if (!minDate || !maxDate) return "day";
  const spanDays = Math.abs(differenceInCalendarDays(maxDate, minDate));
  if (spanDays <= 45) return "day";
  if (spanDays <= 180) return "week";
  return "month";
}

function allocateProportionally(
  totalAmount: number,
  weights: number[],
): number[] {
  if (weights.length === 0) return [];
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  if (totalWeight <= 0) {
    return weights.map((_, index) => (index === 0 ? round2(totalAmount) : 0));
  }

  const rawAllocations = weights.map((w) =>
    round2((totalAmount * w) / totalWeight),
  );
  const sumAllocated = round2(rawAllocations.reduce((s, v) => s + v, 0));
  const diff = round2(totalAmount - sumAllocated);

  if (Math.abs(diff) > 0) {
    let maxIdx = 0;
    for (let i = 1; i < weights.length; i += 1) {
      if (weights[i] > weights[maxIdx]) maxIdx = i;
    }
    rawAllocations[maxIdx] = round2(rawAllocations[maxIdx] + diff);
  }
  return rawAllocations;
}

function finalizeGroupedRow(
  acc: {
    key: string;
    label: string;
    labelKind?: InvoiceGroupedRow["labelKind"];
    count: number;
    gross: number;
    insurance: number;
    net: number;
    paid: number;
    outstanding: number;
  },
): InvoiceGroupedRow {
  const gross = round2(acc.gross);
  const insurance = round2(acc.insurance);
  const net = round2(acc.net);
  const paid = round2(acc.paid);
  const outstanding = round2(acc.outstanding);
  const average = acc.count > 0 ? round2(net / acc.count) : 0;
  const collectionRate = net > 0 ? round2((paid / net) * 100) : 0;

  return {
    key: acc.key,
    label: acc.label,
    labelKind: acc.labelKind,
    count: acc.count,
    gross,
    insurance,
    net,
    paid,
    outstanding,
    average,
    collectionRate,
  };
}

function computeGroupedRows(
  financialRows: InvoiceListRow[],
  groupBy: InvoiceGroupByDimension,
): InvoiceGroupedRow[] {
  type BucketAcc = {
    key: string;
    label: string;
    labelKind?: InvoiceGroupedRow["labelKind"];
    invoiceIds: Set<string>;
    gross: number;
    insurance: number;
    net: number;
    paid: number;
    outstanding: number;
  };

  const buckets = new Map<string, BucketAcc>();

  const ensureBucket = (
    key: string,
    label: string,
    labelKind: InvoiceGroupedRow["labelKind"] = "raw",
  ): BucketAcc => {
    let existing = buckets.get(key);
    if (!existing) {
      existing = {
        key,
        label,
        labelKind,
        invoiceIds: new Set<string>(),
        gross: 0,
        insurance: 0,
        net: 0,
        paid: 0,
        outstanding: 0,
      };
      buckets.set(key, existing);
    }
    return existing;
  };

  if (groupBy === "category") {
    for (const row of financialRows) {
      const fin = computeInvoiceFinancials(row);
      const catTotals = new Map<BillingItemCategory, number>();

      for (const item of row.invoice_items) {
        const lineTotal =
          item.total_price !== null && item.total_price !== undefined
            ? Number(item.total_price)
            : Number(item.quantity ?? 1) * Number(item.unit_price ?? 0);
        const cat = (item.category ?? "other") as BillingItemCategory;
        catTotals.set(cat, round2((catTotals.get(cat) ?? 0) + lineTotal));
      }

      if (catTotals.size === 0) {
        catTotals.set("other", fin.gross);
      }

      const entries = Array.from(catTotals.entries());
      const weights = entries.map(([, amount]) => Math.max(0, amount));
      const grossShares =
        entries.length === 1
          ? [fin.gross]
          : allocateProportionally(fin.gross, weights);
      const insShares = allocateProportionally(fin.insurance, weights);
      const netShares = entries.map((_, i) =>
        round2(Math.max(0, grossShares[i] - insShares[i])),
      );
      const paidShares = allocateProportionally(fin.paid, weights);
      const outShares = entries.map((_, i) =>
        round2(Math.max(0, netShares[i] - paidShares[i])),
      );

      entries.forEach(([category], index) => {
        const bucket = ensureBucket(category, category, "category");
        bucket.invoiceIds.add(row.id);
        bucket.gross = round2(bucket.gross + grossShares[index]);
        bucket.insurance = round2(bucket.insurance + insShares[index]);
        bucket.net = round2(bucket.net + netShares[index]);
        bucket.paid = round2(bucket.paid + paidShares[index]);
        bucket.outstanding = round2(bucket.outstanding + outShares[index]);
      });
    }

    return Array.from(buckets.values())
      .map((b) =>
        finalizeGroupedRow({
          key: b.key,
          label: b.label,
          labelKind: b.labelKind,
          count: b.invoiceIds.size,
          gross: b.gross,
          insurance: b.insurance,
          net: b.net,
          paid: b.paid,
          outstanding: b.outstanding,
        }),
      )
      .sort((a, b) => b.gross - a.gross);
  }

  if (groupBy === "payment_method") {
    for (const row of financialRows) {
      const fin = computeInvoiceFinancials(row);
      const methodPaidMap = new Map<string, number>();

      for (const payment of row.payments) {
        if (payment.status !== "paid") continue;
        const method = payment.payment_method || "other";
        methodPaidMap.set(
          method,
          round2((methodPaidMap.get(method) ?? 0) + Number(payment.amount ?? 0)),
        );
      }

      const slices: Array<{
        key: string;
        labelKind: InvoiceGroupedRow["labelKind"];
        weight: number;
        paid: number;
        outstanding: number;
      }> = [];

      for (const [method, amount] of methodPaidMap.entries()) {
        if (amount > 0 || methodPaidMap.size === 1) {
          slices.push({
            key: method,
            labelKind: "payment_method",
            weight: Math.max(0, amount),
            paid: round2(amount),
            outstanding: 0,
          });
        }
      }

      if (fin.outstanding > 0 || slices.length === 0) {
        slices.push({
          key: "unpaid",
          labelKind: "unpaid",
          weight: Math.max(0, fin.outstanding),
          paid: 0,
          outstanding: fin.outstanding,
        });
      }

      const weights = slices.map((s) => s.weight);
      const grossShares = allocateProportionally(fin.gross, weights);
      const insShares = allocateProportionally(fin.insurance, weights);
      const netShares = allocateProportionally(fin.net, weights);

      slices.forEach((slice, index) => {
        const bucket = ensureBucket(slice.key, slice.key, slice.labelKind);
        bucket.invoiceIds.add(row.id);
        bucket.gross = round2(bucket.gross + grossShares[index]);
        bucket.insurance = round2(bucket.insurance + insShares[index]);
        bucket.net = round2(bucket.net + netShares[index]);
        bucket.paid = round2(bucket.paid + slice.paid);
        bucket.outstanding = round2(bucket.outstanding + slice.outstanding);
      });
    }

    return Array.from(buckets.values())
      .map((b) =>
        finalizeGroupedRow({
          key: b.key,
          label: b.label,
          labelKind: b.labelKind,
          count: b.invoiceIds.size,
          gross: b.gross,
          insurance: b.insurance,
          net: b.net,
          paid: b.paid,
          outstanding: b.outstanding,
        }),
      )
      .sort((a, b) => b.paid - a.paid || b.outstanding - a.outstanding);
  }

  for (const row of financialRows) {
    const fin = computeInvoiceFinancials(row);
    let key = "__unassigned__";
    let label = "Unassigned";
    let labelKind: InvoiceGroupedRow["labelKind"] = "raw";

    switch (groupBy) {
      case "day":
      case "week":
      case "month": {
        const date = new Date(row.created_at);
        if (isValid(date)) {
          const bucket = getBucketForDate(date, groupBy);
          key = bucket.key;
          label =
            groupBy === "day"
              ? format(date, "MMM d, yyyy")
              : groupBy === "week"
                ? `${format(startOfWeek(date, { weekStartsOn: 1 }), "MMM d, yyyy")}`
                : format(date, "MMM yyyy");
        }
        break;
      }
      case "doctor": {
        if (row.creator?.id) {
          key = row.creator.id;
          label = row.creator.full_name || "Unknown";
        } else {
          key = "__unassigned__";
          label = "Unassigned";
          labelKind = "unassigned";
        }
        break;
      }
      case "branch": {
        if (row.branch?.id || row.branch_id) {
          key = row.branch?.id ?? row.branch_id ?? "__unassigned__";
          label = row.branch?.name || key.slice(0, 8);
        } else {
          key = "__unassigned__";
          label = "Unassigned";
          labelKind = "unassigned";
        }
        break;
      }
      case "status": {
        key = row.status;
        label = row.status;
        labelKind = "status";
        break;
      }
      case "insurance_provider": {
        const providerName =
          row.insurance_claims[0]?.patient_insurances?.insurance_providers
            ?.name ?? null;
        if (providerName) {
          key = providerName;
          label = providerName;
        } else {
          key = "__self_pay__";
          label = "Self-Pay";
          labelKind = "self_pay";
        }
        break;
      }
    }

    const bucket = ensureBucket(key, label, labelKind);
    bucket.invoiceIds.add(row.id);
    bucket.gross = round2(bucket.gross + fin.gross);
    bucket.insurance = round2(bucket.insurance + fin.insurance);
    bucket.net = round2(bucket.net + fin.net);
    bucket.paid = round2(bucket.paid + fin.paid);
    bucket.outstanding = round2(bucket.outstanding + fin.outstanding);
  }

  const finalized = Array.from(buckets.values()).map((b) =>
    finalizeGroupedRow({
      key: b.key,
      label: b.label,
      labelKind: b.labelKind,
      count: b.invoiceIds.size,
      gross: b.gross,
      insurance: b.insurance,
      net: b.net,
      paid: b.paid,
      outstanding: b.outstanding,
    }),
  );

  if (groupBy === "day" || groupBy === "week" || groupBy === "month") {
    return finalized.sort((a, b) => a.key.localeCompare(b.key));
  }
  return finalized.sort((a, b) => b.net - a.net || b.count - a.count);
}

export function computeInvoiceAnalytics(
  rows: InvoiceListRow[],
  filters: Pick<
    InvoiceFilterInput,
    "statuses" | "groupBy" | "datePreset" | "dateFrom" | "dateTo"
  >,
  now: Date = new Date(),
): Omit<
  InvoiceAnalyticsResponse,
  "invoices" | "totalMatchingCount" | "tableTruncated" | "readOnly" | "branchScoped"
> {
  const cancelledExcludedByDefault = shouldExcludeCancelledFromTotals(
    filters.statuses,
  );
  const financialRows = cancelledExcludedByDefault
    ? rows.filter((row) => row.status !== "cancelled")
    : rows;
  const cancelledCount = rows.filter((r) => r.status === "cancelled").length;

  let draftCount = 0;
  let issuedCount = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let totalGross = 0;
  let totalInsurance = 0;
  let totalNet = 0;
  let totalPaid = 0;
  let totalOutstanding = 0;

  for (const row of financialRows) {
    if (row.status === "draft") draftCount += 1;
    else if (row.status === "issued") issuedCount += 1;
    else if (row.status === "paid") paidCount += 1;

    const fin = computeInvoiceFinancials(row);
    if (fin.outstanding >= 0.01) unpaidCount += 1;

    totalGross = round2(totalGross + fin.gross);
    totalInsurance = round2(totalInsurance + fin.insurance);
    totalNet = round2(totalNet + fin.net);
    totalPaid = round2(totalPaid + fin.paid);
    totalOutstanding = round2(totalOutstanding + fin.outstanding);
  }

  const activeInvoices = financialRows.length;
  const averageInvoice =
    activeInvoices > 0 ? round2(totalNet / activeInvoices) : 0;
  const collectionRate =
    totalNet > 0 ? round2((totalPaid / totalNet) * 100) : 0;

  const kpis: InvoiceKpiSummary = {
    totalInvoices: rows.length,
    activeInvoices,
    cancelledCount,
    draftCount,
    issuedCount,
    paidCount,
    unpaidCount,
    totalGross,
    totalInsurance,
    totalNet,
    totalPaid,
    totalOutstanding,
    averageInvoice,
    collectionRate,
  };

  // Trend series
  const trendGranularity = resolveTrendGranularity(financialRows, filters, now);
  const trendMap = new Map<string, InvoiceTrendPoint>();
  for (const row of financialRows) {
    const d = new Date(row.created_at);
    if (!isValid(d)) continue;
    const bucket = getBucketForDate(d, trendGranularity);
    const fin = computeInvoiceFinancials(row);
    const existing = trendMap.get(bucket.key) ?? {
      key: bucket.key,
      label: bucket.label,
      gross: 0,
      net: 0,
      paid: 0,
      outstanding: 0,
      count: 0,
    };
    existing.gross = round2(existing.gross + fin.gross);
    existing.net = round2(existing.net + fin.net);
    existing.paid = round2(existing.paid + fin.paid);
    existing.outstanding = round2(existing.outstanding + fin.outstanding);
    existing.count += 1;
    trendMap.set(bucket.key, existing);
  }
  const trendSeries = Array.from(trendMap.values()).sort((a, b) =>
    a.key.localeCompare(b.key),
  );

  // Status breakdown
  const statusMap = new Map<string, { amount: number; count: number }>();
  for (const row of financialRows) {
    const fin = computeInvoiceFinancials(row);
    const entry = statusMap.get(row.status) ?? { amount: 0, count: 0 };
    entry.amount = round2(entry.amount + fin.net);
    entry.count += 1;
    statusMap.set(row.status, entry);
  }
  const statusTotalCount = Math.max(1, financialRows.length);
  const statusBreakdown: InvoiceBreakdownSlice[] = Array.from(
    statusMap.entries(),
  ).map(([status, val]) => ({
    key: status,
    label: status,
    amount: val.amount,
    count: val.count,
    share: round2((val.count / statusTotalCount) * 100),
  }));

  // Payment method breakdown
  const paymentMap = new Map<string, { amount: number; count: number }>();
  for (const row of financialRows) {
    const fin = computeInvoiceFinancials(row);
    const seenMethods = new Set<string>();
    for (const p of row.payments) {
      if (p.status !== "paid") continue;
      const method = p.payment_method || "other";
      const entry = paymentMap.get(method) ?? { amount: 0, count: 0 };
      entry.amount = round2(entry.amount + Number(p.amount ?? 0));
      if (!seenMethods.has(method)) {
        entry.count += 1;
        seenMethods.add(method);
      }
      paymentMap.set(method, entry);
    }
    if (fin.outstanding >= 0.01) {
      const unpaidEntry = paymentMap.get("unpaid") ?? { amount: 0, count: 0 };
      unpaidEntry.amount = round2(unpaidEntry.amount + fin.outstanding);
      unpaidEntry.count += 1;
      paymentMap.set("unpaid", unpaidEntry);
    }
  }
  const paymentSum = Array.from(paymentMap.values()).reduce(
    (s, e) => s + e.amount,
    0,
  );
  const paymentMethodBreakdown: InvoiceBreakdownSlice[] = Array.from(
    paymentMap.entries(),
  )
    .map(([key, val]) => ({
      key,
      label: key,
      amount: val.amount,
      count: val.count,
      share: paymentSum > 0 ? round2((val.amount / paymentSum) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  // Category breakdown (uses groupedRows logic when grouped by category for exact parity)
  const categoryRows = computeGroupedRows(financialRows, "category");
  const categoryBreakdown: InvoiceCategorySlice[] = categoryRows.map((row) => ({
    category: row.key as BillingItemCategory,
    gross: row.gross,
    net: row.net,
    paid: row.paid,
    count: row.count,
  }));

  const groupedRows = computeGroupedRows(financialRows, filters.groupBy);
  const groupedTotals: InvoiceGroupedRow = {
    key: "__totals__",
    label: "Total",
    count: activeInvoices,
    gross: totalGross,
    insurance: totalInsurance,
    net: totalNet,
    paid: totalPaid,
    outstanding: totalOutstanding,
    average: averageInvoice,
    collectionRate,
  };

  return {
    kpis,
    trendGranularity,
    trendSeries,
    statusBreakdown,
    paymentMethodBreakdown,
    categoryBreakdown,
    groupedRows,
    groupedTotals,
    cancelledExcludedByDefault,
  };
}
