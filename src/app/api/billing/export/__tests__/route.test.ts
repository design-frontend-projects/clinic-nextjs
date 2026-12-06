import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const mockRequireContext = vi.fn();
const mockQueryInvoices = vi.fn();

vi.mock("@/lib/billing-analytics-server", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/billing-analytics-server")
  >("@/lib/billing-analytics-server");
  return {
    ...actual,
    requireInvoiceAnalyticsContext: (...args: unknown[]) =>
      mockRequireContext(...args),
    querySerializedInvoices: (...args: unknown[]) =>
      mockQueryInvoices(...args),
  };
});

import { POST } from "../route";

function makeRequest(body: unknown): NextRequest {
  return new Request("http://localhost:4005/api/billing/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

describe("POST /api/billing/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 400 on invalid payload", async () => {
    const res = await POST(makeRequest({ mode: "invalid-mode" }));
    expect(res.status).toBe(400);
  });

  it("returns 403 when permission is forbidden", async () => {
    mockRequireContext.mockRejectedValue(
      new Error("Forbidden: Missing required permission (invoice.read)"),
    );

    const res = await POST(makeRequest({ mode: "staff" }));
    expect(res.status).toBe(403);
  });

  it("returns 200 with .xlsx attachment when authorized", async () => {
    mockRequireContext.mockResolvedValue({
      tenant: {
        profileId: "55555555-5555-4555-8555-555555555555",
        clinicName: "Test Clinic",
        branchName: "Main",
        currency: null,
      },
      clinicId: "11111111-1111-4111-8111-111111111111",
      db: {},
      enforceBranchId: null,
      readOnly: false,
      billingRole: true,
    });
    mockQueryInvoices.mockResolvedValue([]);

    const res = await POST(
      makeRequest({
        mode: "admin",
        datePreset: "this_month",
        locale: "en",
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(res.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="invoices-report-\d{4}-\d{2}-\d{2}\.xlsx"$/,
    );

    const bytes = await res.arrayBuffer();
    expect(bytes.byteLength).toBeGreaterThan(100);
  });
});
