import { describe, it, expect } from "vitest";
import {
  computeInvoiceAnalytics,
  computeInvoiceFinancials,
  resolveDatePresetRange,
  shouldExcludeCancelledFromTotals,
} from "@/lib/billing-analytics";
import type { InvoiceListRow } from "@/types/billing.types";

function makeInvoice(overrides: Partial<InvoiceListRow> = {}): InvoiceListRow {
  return {
    id: "inv-1",
    clinic_id: "clinic-1",
    branch_id: "branch-1",
    branch: { id: "branch-1", name: "Main Branch" },
    patient_id: "pat-1",
    appointment_id: null,
    appointments: null,
    created_by: "doc-1",
    invoice_number: "INV-001",
    invoice_type: "visit",
    total_amount: 300,
    status: "paid",
    created_at: "2026-12-02T10:00:00.000Z",
    updated_at: "2026-12-02T10:00:00.000Z",
    creator: { id: "doc-1", full_name: "Dr. Alice", role: "doctor" },
    patients: {
      id: "pat-1",
      first_name: "Omar",
      last_name: "Ali",
      phone: "+20100000000",
      email: "omar@test.com",
    },
    invoice_items: [
      {
        id: "item-1",
        catalog_item_id: null,
        category: "consultation",
        description: "Consultation",
        quantity: 1,
        unit_price: 200,
        total_price: 200,
      },
      {
        id: "item-2",
        catalog_item_id: null,
        category: "lab",
        description: "Blood panel",
        quantity: 1,
        unit_price: 100,
        total_price: 100,
      },
    ],
    payments: [
      {
        id: "pay-1",
        amount: 240,
        payment_method: "card",
        status: "paid",
        paid_at: "2026-12-02T11:00:00.000Z",
      },
    ],
    insurance_claims: [
      {
        id: "claim-1",
        claim_amount: 60,
        status: "submitted",
        patient_insurances: {
          insurance_providers: { name: "MedCare" },
        },
      },
    ],
    _count: { invoice_history: 1 },
    ...overrides,
  };
}

describe("billing-analytics domain engine", () => {
  it("computes invoice financials accurately including insurance and balance due", () => {
    const fin = computeInvoiceFinancials(makeInvoice());
    expect(fin).toEqual({
      gross: 300,
      insurance: 60,
      net: 240,
      paid: 240,
      outstanding: 0,
      overpayment: 0,
    });

    const partial = computeInvoiceFinancials(
      makeInvoice({
        status: "issued",
        payments: [
          {
            id: "pay-1",
            amount: 100,
            payment_method: "cash",
            status: "paid",
            paid_at: "2026-12-02T11:00:00.000Z",
          },
          {
            id: "pay-2",
            amount: 140,
            payment_method: "card",
            status: "pending",
            paid_at: null,
          },
        ],
      }),
    );
    expect(partial.paid).toBe(100);
    expect(partial.outstanding).toBe(140);
  });

  it("excludes cancelled invoices from KPIs by default and includes them when explicitly filtered", () => {
    const rows: InvoiceListRow[] = [
      makeInvoice({ id: "inv-1", total_amount: 300, status: "paid" }),
      makeInvoice({
        id: "inv-2",
        total_amount: 500,
        status: "cancelled",
        payments: [],
        insurance_claims: [],
      }),
    ];

    expect(shouldExcludeCancelledFromTotals([])).toBe(true);
    expect(shouldExcludeCancelledFromTotals(["cancelled"])).toBe(false);

    const defaultAnalytics = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "status",
      datePreset: "this_month",
    });

    expect(defaultAnalytics.cancelledExcludedByDefault).toBe(true);
    expect(defaultAnalytics.kpis.totalInvoices).toBe(2);
    expect(defaultAnalytics.kpis.activeInvoices).toBe(1);
    expect(defaultAnalytics.kpis.cancelledCount).toBe(1);
    expect(defaultAnalytics.kpis.totalGross).toBe(300);

    const cancelledIncluded = computeInvoiceAnalytics(rows, {
      statuses: ["cancelled"],
      groupBy: "status",
      datePreset: "this_month",
    });

    expect(cancelledIncluded.cancelledExcludedByDefault).toBe(false);
    expect(cancelledIncluded.kpis.activeInvoices).toBe(2);
    expect(cancelledIncluded.kpis.totalGross).toBe(800);
  });

  it("allocates multi-category invoices proportionally so category totals match grand total", () => {
    const rows: InvoiceListRow[] = [
      makeInvoice({ id: "inv-1" }), // 200 consultation + 100 lab, 60 ins, 240 paid
      makeInvoice({
        id: "inv-2",
        total_amount: 150,
        status: "issued",
        creator: { id: "doc-2", full_name: "Dr. Bob", role: "doctor" },
        branch: { id: "branch-2", name: "West Branch" },
        branch_id: "branch-2",
        invoice_items: [
          {
            id: "item-3",
            catalog_item_id: null,
            category: "pharmacy",
            description: "Meds",
            quantity: 1,
            unit_price: 150,
            total_price: 150,
          },
        ],
        payments: [],
        insurance_claims: [],
      }),
    ];

    const res = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "category",
      datePreset: "this_month",
    });

    const sumGross = res.groupedRows.reduce((s, r) => s + r.gross, 0);
    const sumInsurance = res.groupedRows.reduce((s, r) => s + r.insurance, 0);
    const sumNet = res.groupedRows.reduce((s, r) => s + r.net, 0);
    const sumPaid = res.groupedRows.reduce((s, r) => s + r.paid, 0);
    const sumOut = res.groupedRows.reduce((s, r) => s + r.outstanding, 0);

    expect(Math.round(sumGross * 100) / 100).toBe(res.groupedTotals.gross);
    expect(Math.round(sumInsurance * 100) / 100).toBe(
      res.groupedTotals.insurance,
    );
    expect(Math.round(sumNet * 100) / 100).toBe(res.groupedTotals.net);
    expect(Math.round(sumPaid * 100) / 100).toBe(res.groupedTotals.paid);
    expect(Math.round(sumOut * 100) / 100).toBe(res.groupedTotals.outstanding);

    const consultation = res.groupedRows.find((r) => r.key === "consultation");
    const lab = res.groupedRows.find((r) => r.key === "lab");
    expect(consultation?.gross).toBe(200);
    expect(consultation?.insurance).toBe(40);
    expect(consultation?.paid).toBe(160);
    expect(lab?.gross).toBe(100);
    expect(lab?.insurance).toBe(20);
    expect(lab?.paid).toBe(80);
  });

  it("groups cleanly across doctor, branch, insurance_provider, payment_method, and day/week/month", () => {
    const rows: InvoiceListRow[] = [
      makeInvoice({
        id: "inv-1",
        created_at: "2026-12-01T09:00:00.000Z",
      }),
      makeInvoice({
        id: "inv-2",
        created_at: "2026-12-03T12:00:00.000Z",
        status: "issued",
        total_amount: 100,
        creator: null,
        branch: null,
        branch_id: null,
        payments: [],
        insurance_claims: [],
      }),
    ];

    const byDoctor = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "doctor",
      datePreset: "this_month",
    });
    expect(byDoctor.groupedRows.map((r) => r.key)).toEqual([
      "doc-1",
      "__unassigned__",
    ]);

    const byBranch = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "branch",
      datePreset: "this_month",
    });
    expect(byBranch.groupedRows.map((r) => r.key)).toEqual([
      "branch-1",
      "__unassigned__",
    ]);

    const byIns = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "insurance_provider",
      datePreset: "this_month",
    });
    expect(byIns.groupedRows.map((r) => r.key)).toEqual([
      "MedCare",
      "__self_pay__",
    ]);

    const byPayment = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "payment_method",
      datePreset: "this_month",
    });
    expect(byPayment.groupedRows.map((r) => r.key)).toEqual(["card", "unpaid"]);

    const byMonth = computeInvoiceAnalytics(rows, {
      statuses: [],
      groupBy: "month",
      datePreset: "all",
    });
    expect(byMonth.groupedRows).toHaveLength(1);
    expect(byMonth.groupedRows[0].key).toBe("2026-12");
  });

  it("resolves date presets accurately", () => {
    const now = new Date("2026-12-15T14:30:00.000Z");
    const today = resolveDatePresetRange("today", null, null, now);
    expect(today.start?.getDate()).toBe(15);
    expect(today.end?.getDate()).toBe(15);

    const lastMonth = resolveDatePresetRange("last_month", null, null, now);
    expect(lastMonth.start?.getMonth()).toBe(10); // November
    expect(lastMonth.end?.getDate()).toBe(30);

    const all = resolveDatePresetRange("all", null, null, now);
    expect(all).toEqual({ start: null, end: null });

    const custom = resolveDatePresetRange(
      "custom",
      "2026-11-01",
      "2026-11-10",
      now,
    );
    expect(custom.start?.getFullYear()).toBe(2026);
    expect(custom.end?.getDate()).toBe(10);
  });
});
