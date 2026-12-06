import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const prismaMock = vi.hoisted(() => ({
  invoices: {
    findMany: vi.fn(),
  },
  branches: {
    findMany: vi.fn(),
  },
  profiles: {
    findMany: vi.fn(),
  },
  insurance_providers: {
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/db/tenant-context", () => ({
  getTenantDb: () => prismaMock,
}));
vi.mock("@/lib/auth", () => ({
  requireTenantInfo: vi.fn(),
}));
vi.mock("@/lib/permissions", () => ({
  requirePermission: vi.fn(),
}));

import { requireTenantInfo } from "@/lib/auth";
import { requirePermission } from "@/lib/permissions";
import {
  getInvoiceAnalyticsAction,
  getInvoiceFilterOptionsAction,
} from "@/app/actions/billing-analytics";

const mockTenant = vi.mocked(requireTenantInfo);
const mockRequirePermission = vi.mocked(requirePermission);

const CLINIC_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const PROFILE_ID = "55555555-5555-4555-8555-555555555555";

function makeTenant(role: string, branchId: string | null = BRANCH_ID) {
  return {
    userId: "user-1",
    orgId: null,
    profileId: PROFILE_ID,
    role,
    fullName: "Test User",
    email: "test@clinic.test",
    is_profile_completed: true,
    is_owner: role === "owner",
    clinicId: CLINIC_ID,
    clinicName: "Test Clinic",
    subscriptionPlan: "pro",
    branchId,
    branchName: "Main Branch",
    branchLocked: role === "staff" || role === "doctor",
    profileStatus: "active",
    clinicStatus: "active",
    auth_user_id: "user-1",
  };
}

describe("billing-analytics server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.invoices.findMany.mockResolvedValue([]);
    prismaMock.branches.findMany.mockResolvedValue([]);
    prismaMock.profiles.findMany.mockResolvedValue([]);
    prismaMock.insurance_providers.findMany.mockResolvedValue([]);
  });

  it("enforces invoice.read and locks branch_id for staff mode", async () => {
    mockTenant.mockResolvedValue(makeTenant("staff", BRANCH_ID) as never);
    mockRequirePermission.mockResolvedValue(true);

    const result = await getInvoiceAnalyticsAction({
      mode: "staff",
      branchId: "99999999-9999-4999-8999-999999999999",
    });

    expect(mockRequirePermission).toHaveBeenCalledWith("invoice.read");
    expect(prismaMock.invoices.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_ID,
          branch_id: BRANCH_ID,
          deleted_at: null,
        }),
      }),
    );
    expect(result.readOnly).toBe(true);
    expect(result.branchScoped).toBe(true);
  });

  it("filters created_by to profileId when doctor enables onlyMine", async () => {
    mockTenant.mockResolvedValue(makeTenant("doctor", BRANCH_ID) as never);

    await getInvoiceAnalyticsAction({
      mode: "doctor",
      onlyMine: true,
      datePreset: "all",
    });

    expect(mockRequirePermission).not.toHaveBeenCalled();
    expect(prismaMock.invoices.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_ID,
          created_by: PROFILE_ID,
        }),
      }),
    );
  });

  it("serializes Prisma.Decimal and Date values cleanly and skips branch options when branchScoped", async () => {
    mockTenant.mockResolvedValue(makeTenant("admin", null) as never);
    const createdAt = new Date("2026-12-04T10:00:00.000Z");
    prismaMock.invoices.findMany.mockResolvedValue([
      {
        id: "inv-1",
        clinic_id: CLINIC_ID,
        branch_id: BRANCH_ID,
        branches: { id: BRANCH_ID, name: "Main Branch" },
        patient_id: null,
        created_by: PROFILE_ID,
        invoice_number: "INV-99",
        invoice_type: "visit",
        total_amount: new Prisma.Decimal("120.50"),
        status: "paid",
        created_at: createdAt,
        updated_at: createdAt,
        creator: { id: PROFILE_ID, full_name: "Dr. Test", role: "doctor" },
        patients: null,
        invoice_items: [
          {
            id: "it-1",
            catalog_item_id: null,
            category: "consultation",
            description: "Consult",
            quantity: 1,
            unit_price: new Prisma.Decimal("120.50"),
            total_price: new Prisma.Decimal("120.50"),
          },
        ],
        payments: [
          {
            id: "p-1",
            amount: new Prisma.Decimal("120.50"),
            payment_method: "cash",
            status: "paid",
            paid_at: createdAt,
          },
        ],
        insurance_claims: [],
        _count: { invoice_history: 1 },
      },
    ]);

    const res = await getInvoiceAnalyticsAction({
      mode: "admin",
      datePreset: "all",
      categories: ["consultation"],
      paymentMethods: ["cash"],
      insuranceMode: "self_pay",
    });

    expect(res.kpis.totalGross).toBe(120.5);
    expect(res.invoices[0].total_amount).toBe(120.5);
    expect(typeof res.invoices[0].created_at).toBe("string");

    mockTenant.mockResolvedValue(makeTenant("staff", BRANCH_ID) as never);
    const staffOpts = await getInvoiceFilterOptionsAction("staff");
    expect(staffOpts.branchScoped).toBe(true);
    expect(staffOpts.branches).toEqual([]);
  });
});
