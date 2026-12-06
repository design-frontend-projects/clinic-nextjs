import type { Prisma } from "@prisma/client";
import { requireTenantInfo, type TenantInfo } from "@/lib/auth";
import { getTenantDb, type TenantDbClient } from "@/lib/db/tenant-context";
import { requirePermission } from "@/lib/permissions";
import { isBillingRole } from "@/lib/invoice-permissions";
import { isBranchLockedRole } from "@/types/clinic.types";
import { resolveDatePresetRange } from "@/lib/billing-analytics";
import type {
  BillingItemCategory,
  InvoiceListRow,
} from "@/types/billing.types";
import type {
  BillingPageMode,
  InvoiceFilterInput,
} from "@/types/billing-analytics.types";

export const MAX_ANALYTICS_INVOICES = 10_000;
export const MAX_TABLE_INVOICES = 500;

function toNumberOrNull(
  value: { toNumber(): number } | number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const num =
    typeof value === "object" && "toNumber" in value
      ? value.toNumber()
      : Number(value);
  return Number.isFinite(num) ? num : null;
}

export interface InvoiceAnalyticsContext {
  tenant: TenantInfo;
  clinicId: string;
  db: TenantDbClient;
  enforceBranchId: string | null;
  readOnly: boolean;
  billingRole: boolean;
}

export async function requireInvoiceAnalyticsContext(
  mode: BillingPageMode,
): Promise<InvoiceAnalyticsContext> {
  const tenant = await requireTenantInfo();
  if (!tenant.clinicId) {
    throw new Error("Unauthorized: clinic context is required");
  }

  const billingRole = isBillingRole(tenant.role);
  if (!billingRole) {
    await requirePermission("invoice.read");
  }

  const branchLocked =
    mode === "staff" || (!billingRole && isBranchLockedRole(tenant.role));
  const enforceBranchId = branchLocked ? (tenant.branchId ?? null) : null;
  const readOnly = mode === "staff" || !billingRole;

  return {
    tenant,
    clinicId: tenant.clinicId,
    db: getTenantDb(tenant.schemaName),
    enforceBranchId,
    readOnly,
    billingRole,
  };
}

export function buildInvoicePrismaWhere(
  clinicId: string,
  profileId: string,
  filters: InvoiceFilterInput,
  enforceBranchId: string | null,
): Prisma.invoicesWhereInput {
  const where: Prisma.invoicesWhereInput = {
    clinic_id: clinicId,
    deleted_at: null,
  };

  if (enforceBranchId) {
    where.branch_id = enforceBranchId;
  } else if (filters.branchId) {
    where.branch_id = filters.branchId;
  }

  const { start, end } = resolveDatePresetRange(
    filters.datePreset,
    filters.dateFrom,
    filters.dateTo,
  );
  if (start || end) {
    where.created_at = {
      ...(start ? { gte: start } : {}),
      ...(end ? { lte: end } : {}),
    };
  }

  if (filters.statuses.length > 0) {
    where.status = { in: filters.statuses };
  }

  if (filters.onlyMine) {
    where.created_by = profileId;
  } else if (filters.creatorId) {
    where.created_by = filters.creatorId;
  }

  if (filters.minAmount != null || filters.maxAmount != null) {
    where.total_amount = {
      ...(filters.minAmount != null ? { gte: filters.minAmount } : {}),
      ...(filters.maxAmount != null ? { lte: filters.maxAmount } : {}),
    };
  }

  const trimmedSearch = filters.search.trim();
  if (trimmedSearch) {
    where.OR = [
      { invoice_number: { contains: trimmedSearch, mode: "insensitive" } },
      {
        patients: {
          first_name: { contains: trimmedSearch, mode: "insensitive" },
        },
      },
      {
        patients: {
          last_name: { contains: trimmedSearch, mode: "insensitive" },
        },
      },
      {
        patients: {
          phone: { contains: trimmedSearch, mode: "insensitive" },
        },
      },
      {
        patients: {
          email: { contains: trimmedSearch, mode: "insensitive" },
        },
      },
    ];
  }

  if (filters.categories.length > 0) {
    where.invoice_items = {
      some: {
        deleted_at: null,
        category: { in: filters.categories },
      },
    };
  }

  if (filters.paymentMethods.length > 0) {
    where.payments = {
      some: {
        deleted_at: null,
        status: "paid",
        payment_method: { in: filters.paymentMethods },
      },
    };
  }

  if (filters.insuranceProviderId) {
    where.insurance_claims = {
      some: {
        patient_insurances: {
          provider_id: filters.insuranceProviderId,
        },
      },
    };
  } else if (filters.insuranceMode === "insured") {
    where.insurance_claims = { some: {} };
  } else if (filters.insuranceMode === "self_pay") {
    where.insurance_claims = { none: {} };
  }

  return where;
}

export async function querySerializedInvoices(
  db: TenantDbClient,
  where: Prisma.invoicesWhereInput,
  take: number = MAX_ANALYTICS_INVOICES,
): Promise<InvoiceListRow[]> {
  const rows = await db.invoices.findMany({
    where,
    include: {
      branches: {
        select: {
          id: true,
          name: true,
        },
      },
      appointments: {
        select: {
          id: true,
          appointment_date: true,
          status: true,
        },
      },
      creator: {
        select: {
          id: true,
          full_name: true,
          role: true,
        },
      },
      patients: {
        select: {
          id: true,
          first_name: true,
          last_name: true,
          phone: true,
          email: true,
        },
      },
      invoice_items: {
        where: { deleted_at: null },
        select: {
          id: true,
          catalog_item_id: true,
          category: true,
          description: true,
          quantity: true,
          unit_price: true,
          total_price: true,
        },
      },
      payments: {
        where: { deleted_at: null },
        select: {
          id: true,
          amount: true,
          payment_method: true,
          status: true,
          paid_at: true,
        },
      },
      insurance_claims: {
        select: {
          id: true,
          claim_amount: true,
          status: true,
          patient_insurances: {
            select: {
              insurance_providers: {
                select: { name: true },
              },
            },
          },
        },
      },
      _count: {
        select: {
          invoice_history: true,
        },
      },
    },
    orderBy: { created_at: "desc" },
    take,
  });

  return rows.map((inv) => ({
    id: inv.id,
    clinic_id: inv.clinic_id,
    branch_id: inv.branch_id,
    branch: inv.branches
      ? {
          id: inv.branches.id,
          name: inv.branches.name,
        }
      : null,
    patient_id: inv.patient_id,
    appointment_id: inv.appointment_id,
    created_by: inv.created_by,
    invoice_number: inv.invoice_number,
    invoice_type: inv.invoice_type,
    total_amount: toNumberOrNull(inv.total_amount),
    status: inv.status,
    created_at: inv.created_at.toISOString(),
    updated_at: inv.updated_at.toISOString(),
    appointments: inv.appointments
      ? {
          id: inv.appointments.id,
          appointment_date: inv.appointments.appointment_date.toISOString(),
          status: inv.appointments.status,
        }
      : null,
    creator: inv.creator
      ? {
          id: inv.creator.id,
          full_name: inv.creator.full_name,
          role: inv.creator.role,
        }
      : null,
    patients: inv.patients
      ? {
          id: inv.patients.id,
          first_name: inv.patients.first_name,
          last_name: inv.patients.last_name,
          phone: inv.patients.phone,
          email: inv.patients.email,
        }
      : null,
    invoice_items: inv.invoice_items.map((item) => ({
      id: item.id,
      catalog_item_id: item.catalog_item_id,
      category: (item.category as BillingItemCategory) ?? "other",
      description: item.description,
      quantity: item.quantity,
      unit_price: toNumberOrNull(item.unit_price),
      total_price: toNumberOrNull(item.total_price),
    })),
    payments: inv.payments.map((payment) => ({
      id: payment.id,
      amount: toNumberOrNull(payment.amount),
      payment_method: payment.payment_method,
      status: payment.status,
      paid_at: payment.paid_at ? payment.paid_at.toISOString() : null,
    })),
    insurance_claims: inv.insurance_claims.map((claim) => ({
      id: claim.id,
      claim_amount: toNumberOrNull(claim.claim_amount),
      status: claim.status,
      patient_insurances: claim.patient_insurances
        ? {
            insurance_providers: claim.patient_insurances.insurance_providers
              ? { name: claim.patient_insurances.insurance_providers.name }
              : null,
          }
        : null,
    })),
    _count: {
      invoice_history: inv._count.invoice_history,
    },
  }));
}
