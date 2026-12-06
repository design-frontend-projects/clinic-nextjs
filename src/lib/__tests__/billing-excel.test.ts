import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import {
  buildBillingExcelBuffer,
  sanitizeExcelString,
  type BillingExcelLabels,
} from "@/lib/billing-excel";
import { computeInvoiceAnalytics } from "@/lib/billing-analytics";
import { DEFAULT_TENANT_CURRENCY } from "@/lib/currency";
import type { InvoiceListRow } from "@/types/billing.types";
import { INVOICE_AGGREGATION_METRICS } from "@/types/billing-analytics.types";

const LABELS: BillingExcelLabels = {
  sheets: {
    summary: "Summary",
    aggregations: "Aggregations",
    invoices: "Invoices",
    lineItems: "Line Items",
  },
  summary: {
    title: "Clinic Report",
    clinic: "Clinic",
    branch: "Branch",
    generatedAt: "Generated At",
    filtersApplied: "Filters",
    metricCol: "Metric",
    valueCol: "Value",
    totalMatchingInvoices: "Total",
    activeInvoices: "Active",
    cancelledExcluded: "Cancelled",
    grossBilled: "Gross",
    insuranceCovered: "Insurance",
    netPayable: "Net",
    collected: "Collected",
    outstanding: "Outstanding",
    averageInvoice: "Average",
    collectionRate: "Rate",
  },
  metrics: {
    count: "Count",
    gross: "Gross",
    insurance: "Insurance",
    net: "Net",
    paid: "Paid",
    outstanding: "Balance",
    average: "Average",
    collection_rate: "Rate %",
  },
  groupByLabel: "Day",
  totalsRow: "Grand Total",
  statuses: {
    draft: "Draft",
    issued: "Issued",
    paid: "Paid",
    cancelled: "Cancelled",
  },
  categories: {
    consultation: "Consultation",
    lab: "Lab",
    pharmacy: "Pharmacy",
    prescription: "Prescription",
    procedure: "Procedure",
    other: "Other",
  },
  paymentMethods: {
    cash: "Cash",
    card: "Card",
    bank_transfer: "Bank Transfer",
    insurance: "Insurance",
    other: "Other",
  },
  unassigned: "Unassigned",
  selfPay: "Self-Pay",
  unpaid: "Unpaid",
  walkIn: "Walk-in",
  invoiceCols: {
    invoiceNumber: "Invoice #",
    date: "Date",
    patient: "Patient",
    phone: "Phone",
    doctor: "Doctor",
    branch: "Branch",
    status: "Status",
    paymentMethods: "Methods",
    insuranceProvider: "Insurance",
    gross: "Gross",
    insurance: "Insurance",
    netPayable: "Net",
    paid: "Paid",
    balanceDue: "Balance",
  },
  lineItemCols: {
    invoiceNumber: "Invoice #",
    date: "Date",
    patient: "Patient",
    category: "Category",
    description: "Description",
    quantity: "Qty",
    unitPrice: "Unit Price",
    totalPrice: "Total",
  },
};

describe("billing-excel generator", () => {
  it("sanitizes formula-injection prefixes safely", () => {
    expect(sanitizeExcelString("=CMD()")).toBe("'=CMD()");
    expect(sanitizeExcelString("+123")).toBe("'+123");
    expect(sanitizeExcelString("-SUM(A1)")).toBe("'-SUM(A1)");
    expect(sanitizeExcelString("@evil")).toBe("'@evil");
    expect(sanitizeExcelString("Normal Patient")).toBe("Normal Patient");
  });

  it("produces a valid 4-sheet workbook with numeric currency values and Arabic RTL views", async () => {
    const invoices: InvoiceListRow[] = [
      {
        id: "inv-1",
        clinic_id: "c1",
        branch_id: "b1",
        branch: { id: "b1", name: "Downtown" },
        patient_id: "p1",
        appointment_id: null,
        appointments: null,
        created_by: "d1",
        invoice_number: "INV-100",
        invoice_type: "visit",
        total_amount: 250,
        status: "paid",
        created_at: "2026-12-05T10:00:00.000Z",
        updated_at: "2026-12-05T10:00:00.000Z",
        creator: { id: "d1", full_name: "Dr. Sara", role: "doctor" },
        patients: {
          id: "p1",
          first_name: "=HACK",
          last_name: "Test",
          phone: "+1555",
          email: null,
        },
        invoice_items: [
          {
            id: "i1",
            catalog_item_id: null,
            category: "consultation",
            description: "Visit",
            quantity: 1,
            unit_price: 250,
            total_price: 250,
          },
        ],
        payments: [
          {
            id: "pay1",
            amount: 250,
            payment_method: "cash",
            status: "paid",
            paid_at: "2026-12-05T10:05:00.000Z",
          },
        ],
        insurance_claims: [],
        _count: { invoice_history: 1 },
      },
    ];

    const analytics = computeInvoiceAnalytics(invoices, {
      statuses: [],
      groupBy: "day",
      datePreset: "this_month",
    });

    const buffer = await buildBillingExcelBuffer({
      clinicName: "Al-Shifa Clinic",
      branchName: "Main",
      locale: "ar",
      currency: DEFAULT_TENANT_CURRENCY,
      filtersSummary: "This Month",
      groupBy: "day",
      selectedMetrics: [...INVOICE_AGGREGATION_METRICS],
      analytics,
      invoices,
      includeLineItems: true,
      labels: LABELS,
    });

    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(buffer as unknown as ArrayBuffer);

    expect(loaded.worksheets.map((s) => s.name)).toEqual([
      "Summary",
      "Aggregations",
      "Invoices",
      "Line Items",
    ]);

    for (const sheet of loaded.worksheets) {
      expect(sheet.views[0]?.rightToLeft).toBe(true);
    }

    const invSheet = loaded.getWorksheet("Invoices")!;
    const row2 = invSheet.getRow(2);
    // Patient name starting with '=' must be escaped
    expect(row2.getCell(3).value).toBe("'=HACK Test");
    // Gross amount must be numeric (not formatted string)
    expect(row2.getCell(10).value).toBe(250);
    expect(row2.getCell(10).numFmt).toContain("#,##0.00");
  });
});
