import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import type { TenantDbClient } from "@/lib/db/tenant-context";
import {
  computeCategoryDeductions,
  isPolicyEligible,
  type ProviderDeductionRules,
} from "@/lib/insurance";
import { getInvoicePatientStatusError } from "@/lib/patient-status";
import type {
  BillingItemCategory,
  InvoiceHistorySnapshot,
} from "@/types/billing.types";

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export type PolicyWithProvider = {
  id: string;
  policy_number: string | null;
  is_active: boolean;
  valid_from: Date | null;
  valid_to: Date | null;
  visits_used: number;
  insurance_providers: {
    name: string;
    deduction_type: "fixed" | "percentage";
    deduction_value: unknown;
    consultation_deduction_type?: "fixed" | "percentage" | null;
    consultation_deduction_value?: unknown;
    lab_deduction_type?: "fixed" | "percentage" | null;
    lab_deduction_value?: unknown;
    pharmacy_deduction_type?: "fixed" | "percentage" | null;
    pharmacy_deduction_value?: unknown;
    covered_visits: number | null;
    is_active: boolean;
    deleted_at: Date | null;
  };
};

export function toProviderDeductionRules(
  provider: PolicyWithProvider["insurance_providers"],
): ProviderDeductionRules {
  return {
    deduction_type: provider.deduction_type,
    deduction_value: Number(provider.deduction_value) || 0,
    consultation_deduction_type: provider.consultation_deduction_type ?? null,
    consultation_deduction_value:
      provider.consultation_deduction_value !== null &&
      provider.consultation_deduction_value !== undefined
        ? Number(provider.consultation_deduction_value)
        : null,
    lab_deduction_type: provider.lab_deduction_type ?? null,
    lab_deduction_value:
      provider.lab_deduction_value !== null &&
      provider.lab_deduction_value !== undefined
        ? Number(provider.lab_deduction_value)
        : null,
    pharmacy_deduction_type: provider.pharmacy_deduction_type ?? null,
    pharmacy_deduction_value:
      provider.pharmacy_deduction_value !== null &&
      provider.pharmacy_deduction_value !== undefined
        ? Number(provider.pharmacy_deduction_value)
        : null,
  };
}

/**
 * The policy billing will use for a patient: the explicitly requested one, or
 * the first eligible policy (active provider + validity window + visits left).
 */
export async function findEligiblePolicy(
  db: Pick<TenantDbClient, "patient_insurances">,
  clinicId: string,
  patientId: string,
  policyId?: string,
  allowCurrentVisitUsage: boolean = false,
): Promise<PolicyWithProvider | null> {
  const policies = await db.patient_insurances.findMany({
    where: {
      clinic_id: clinicId,
      patient_id: patientId,
      deleted_at: null,
      ...(policyId ? { id: policyId } : {}),
    },
    include: { insurance_providers: true },
    orderBy: { created_at: "asc" },
  });

  return (
    policies.find((policy) =>
      isPolicyEligible({
        is_active: policy.is_active,
        valid_from: policy.valid_from,
        valid_to: policy.valid_to,
        visits_used: allowCurrentVisitUsage
          ? Math.max(0, policy.visits_used - 1)
          : policy.visits_used,
        provider: {
          is_active:
            policy.insurance_providers.is_active &&
            policy.insurance_providers.deleted_at === null,
          covered_visits: policy.insurance_providers.covered_visits,
        },
      }),
    ) ?? null
  );
}

export function buildInvoiceSnapshot(input: {
  status: string;
  totalAmount: number;
  insuranceDeduction: number;
  paidAmount: number;
  items: Array<{
    catalog_item_id?: string | null;
    category: BillingItemCategory;
    description: string;
    quantity: number;
    unit_price: number;
    total_price: number;
  }>;
  paymentMethod?: string | null;
  paymentAmount?: number | null;
}): InvoiceHistorySnapshot {
  const gross = round2(input.totalAmount);
  const deduction = round2(input.insuranceDeduction);
  const net = round2(Math.max(0, gross - deduction));
  return {
    status: input.status,
    total_amount: gross,
    insurance_deduction: deduction,
    net_amount: net,
    paid_amount: round2(input.paidAmount),
    ...(input.paymentMethod ? { payment_method: input.paymentMethod } : {}),
    ...(input.paymentAmount !== undefined && input.paymentAmount !== null
      ? { payment_amount: round2(input.paymentAmount) }
      : {}),
    items: input.items.map((item) => ({
      catalog_item_id: item.catalog_item_id ?? null,
      category: item.category,
      description: item.description,
      quantity: item.quantity,
      unit_price: round2(item.unit_price),
      total_price: round2(item.total_price),
    })),
  };
}

export type InvoiceTxClient = Pick<
  TenantDbClient,
  | "invoices"
  | "invoice_items"
  | "insurance_claims"
  | "patient_insurances"
  | "invoice_history"
  | "billing_catalog_items"
>;

export interface CreateInvoiceTxItemInput {
  catalog_item_id?: string | null;
  category?: BillingItemCategory;
  description: string;
  quantity: number;
  unit_price: number;
}

export interface CreateInvoiceInTxParams {
  clinicId: string;
  branchId: string | null;
  patientId: string;
  appointmentId: string | null;
  createdBy: string;
  createdByName: string | null;
  createdByRole: string;
  invoiceType?: string;
  status?: "issued" | "draft";
  items: CreateInvoiceTxItemInput[];
  applyInsurance: boolean;
  patientInsuranceId?: string;
  historyReason?: string | null;
}

export interface CreateInvoiceInTxOutcome {
  invoiceId: string;
  invoiceNumber: string;
  invoiceStatus: "issued" | "draft";
  gross: number;
  deduction: number;
  net: number;
  snapshot: InvoiceHistorySnapshot;
}

/**
 * Create an invoice, its line items, optional eligible insurance claim, and
 * initial `invoice_history` row inside an active database transaction.
 */
export async function createInvoiceInTx(
  tx: InvoiceTxClient,
  params: CreateInvoiceInTxParams,
): Promise<CreateInvoiceInTxOutcome> {
  const invoiceId = randomUUID();
  const invoiceNumber = `INV-${invoiceId.slice(0, 8).toUpperCase()}`;
  const invoiceStatus = params.status ?? "issued";
  const gross = round2(
    params.items.reduce(
      (sum, item) => sum + item.quantity * item.unit_price,
      0,
    ),
  );

  await tx.invoices.create({
    data: {
      id: invoiceId,
      clinic_id: params.clinicId,
      branch_id: params.branchId ?? null,
      patient_id: params.patientId,
      appointment_id: params.appointmentId ?? null,
      created_by: params.createdBy,
      invoice_type: params.invoiceType || "visit",
      invoice_number: invoiceNumber,
      total_amount: gross,
      status: invoiceStatus,
    },
  });

  const createdItems = params.items.map((item) => ({
    id: randomUUID(),
    invoice_id: invoiceId,
    clinic_id: params.clinicId,
    catalog_item_id: item.catalog_item_id || null,
    category: item.category ?? ("other" as BillingItemCategory),
    description: item.description,
    quantity: item.quantity,
    unit_price: item.unit_price,
    total_price: round2(item.quantity * item.unit_price),
  }));

  if (createdItems.length > 0) {
    await tx.invoice_items.createMany({
      data: createdItems,
    });
  }

  let deduction = 0;
  if (params.applyInsurance && gross > 0 && params.items.length > 0) {
    const policy = await findEligiblePolicy(
      tx,
      params.clinicId,
      params.patientId,
      params.patientInsuranceId,
    );

    if (policy) {
      const rules = toProviderDeductionRules(policy.insurance_providers);
      const computed = computeCategoryDeductions(
        rules,
        params.items.map((it) => ({
          category: it.category ?? "other",
          quantity: it.quantity,
          unit_price: it.unit_price,
        })),
      );
      deduction = computed.deduction;

      if (deduction > 0) {
        await tx.insurance_claims.create({
          data: {
            id: randomUUID(),
            clinic_id: params.clinicId,
            patient_id: params.patientId,
            insurance_id: policy.id,
            invoice_id: invoiceId,
            claim_amount: deduction,
            status: "submitted",
          },
        });
        await tx.patient_insurances.update({
          where: { id: policy.id },
          data: { visits_used: { increment: 1 } },
        });
      }
    }
  }

  const snapshot = buildInvoiceSnapshot({
    status: invoiceStatus,
    totalAmount: gross,
    insuranceDeduction: deduction,
    paidAmount: 0,
    items: createdItems,
  });

  await tx.invoice_history.create({
    data: {
      clinic_id: params.clinicId,
      invoice_id: invoiceId,
      action: "created",
      changed_by: params.createdBy,
      changed_by_name: params.createdByName ?? null,
      changed_by_role: params.createdByRole,
      reason: params.historyReason ?? null,
      previous_data: undefined,
      new_data: snapshot as unknown as Prisma.InputJsonValue,
    },
  });

  return {
    invoiceId,
    invoiceNumber,
    invoiceStatus,
    gross,
    deduction,
    net: round2(Math.max(0, gross - deduction)),
    snapshot,
  };
}

export interface BookedCatalogItemLike {
  id: string;
  name_en: string;
  name_ar: string;
  category: string;
  price: unknown;
}

export type EnsureAppointmentInvoiceOutcome =
  | {
      status: "existing";
      invoiceId: string;
      invoiceNumber: string;
      invoiceStatus: string;
    }
  | {
      status: "skipped";
      reason: "patient_ineligible";
    }
  | ({
      status: "created";
    } & CreateInvoiceInTxOutcome);

/**
 * Check if an active (non-cancelled, non-deleted) invoice exists for the
 * appointment; if not, create one atomically from the appointment's booked
 * catalog item, the clinic's default active consultation catalog item, or a
 * `draft` ($0) visit invoice if no priced catalog item is configured.
 */
export async function ensureAppointmentInvoiceInTx(
  tx: InvoiceTxClient,
  params: {
    clinicId: string;
    branchId: string | null;
    appointmentId: string;
    patient: {
      id: string;
      status?: string | null;
      deleted_at?: Date | string | null;
    };
    bookedCatalogItem?: BookedCatalogItemLike | null;
    createdBy: string;
    createdByName: string | null;
    createdByRole: string;
    locale?: "en" | "ar";
  },
): Promise<EnsureAppointmentInvoiceOutcome> {
  const existing = await tx.invoices.findFirst({
    where: {
      clinic_id: params.clinicId,
      appointment_id: params.appointmentId,
      status: { not: "cancelled" },
      deleted_at: null,
    },
    select: {
      id: true,
      invoice_number: true,
      status: true,
    },
  });

  if (existing) {
    return {
      status: "existing",
      invoiceId: existing.id,
      invoiceNumber:
        existing.invoice_number || `INV-${existing.id.slice(0, 8).toUpperCase()}`,
      invoiceStatus: existing.status,
    };
  }

  if (getInvoicePatientStatusError(params.patient)) {
    return { status: "skipped", reason: "patient_ineligible" };
  }

  let resolvedItem =
    params.bookedCatalogItem && Number(params.bookedCatalogItem.price) > 0
      ? params.bookedCatalogItem
      : null;

  if (!resolvedItem) {
    resolvedItem = await tx.billing_catalog_items.findFirst({
      where: {
        clinic_id: params.clinicId,
        category: "consultation",
        is_active: true,
        deleted_at: null,
        price: { gt: 0 },
      },
      orderBy: { created_at: "asc" },
      select: {
        id: true,
        name_en: true,
        name_ar: true,
        category: true,
        price: true,
      },
    });
  }

  if (resolvedItem && Number(resolvedItem.price) > 0) {
    const unitPrice = round2(Number(resolvedItem.price));
    const description =
      (params.locale === "ar"
        ? resolvedItem.name_ar?.trim() || resolvedItem.name_en?.trim()
        : resolvedItem.name_en?.trim() || resolvedItem.name_ar?.trim()) ||
      "Consultation";

    const outcome = await createInvoiceInTx(tx, {
      clinicId: params.clinicId,
      branchId: params.branchId,
      patientId: params.patient.id,
      appointmentId: params.appointmentId,
      createdBy: params.createdBy,
      createdByName: params.createdByName,
      createdByRole: params.createdByRole,
      invoiceType: "visit",
      status: "issued",
      items: [
        {
          catalog_item_id: resolvedItem.id,
          category: (resolvedItem.category as BillingItemCategory) ?? "consultation",
          description,
          quantity: 1,
          unit_price: unitPrice,
        },
      ],
      applyInsurance: true,
      historyReason: "Auto-created on examination save",
    });

    return { status: "created", ...outcome };
  }

  const draftOutcome = await createInvoiceInTx(tx, {
    clinicId: params.clinicId,
    branchId: params.branchId,
    patientId: params.patient.id,
    appointmentId: params.appointmentId,
    createdBy: params.createdBy,
    createdByName: params.createdByName,
    createdByRole: params.createdByRole,
    invoiceType: "visit",
    status: "draft",
    items: [],
    applyInsurance: false,
    historyReason:
      "Auto-created draft on examination save (no service price configured)",
  });

  return { status: "created", ...draftOutcome };
}
