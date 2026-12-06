"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";

import {
  getTenantDb,
  runWithTenantSchema,
  type TenantDbClient,
} from "@/lib/db/tenant-context";
import { requireTenantInfo } from "@/lib/auth";
import {
  DEFAULT_TENANT_CURRENCY,
  formatTenantCurrency,
} from "@/lib/currency";
import {
  canEditInvoice,
  isBillingRole,
} from "@/lib/invoice-permissions";
import { auditService } from "@/features/rbac/services/audit.service";
import {
  computeCategoryDeductions,
  isPolicyEligible,
  remainingVisits,
  type ProviderDeductionRules,
} from "@/lib/insurance";
import {
  assertSessionConnected,
  sendTextToPhone,
} from "@/lib/whatsapp/waha-client";
import { getInvoicePatientStatusError } from "@/lib/patient-status";
import {
  billingCatalogItemSchema,
  markInvoicePaidSchema,
  updateInvoiceItemsSchema,
  type BillingCatalogItemData,
  type BillingCatalogItemRow,
  type BillingItemCategory,
  type InvoiceDeliveryResult,
  type InvoiceDetails,
  type InvoiceHistoryEntry,
  type InvoiceHistorySnapshot,
  type MarkInvoicePaidData,
  type MarkInvoicePaidResult,
  type UpdateInvoiceItemsData,
} from "@/types/billing.types";
import {
  createInvoiceSchema,
  type CreateInvoiceData,
  type CreateInvoiceResult,
  type DeductionPreview,
  type DeductionPreviewLineInput,
} from "@/types/insurance.types";

async function requireBillingRole() {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  if (!isBillingRole(tenant.role)) {
    throw new Error(
      "Unauthorized: billing is restricted to owners, admins, super admins, and doctors",
    );
  }
  return tenant;
}

function revalidateBillingPages() {
  revalidatePath("/admin/billing");
  revalidatePath("/doctor/billing");
  revalidatePath("/staff/billing");
  revalidatePath("/staff");
}

function buildInvoiceSnapshot(input: {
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

async function mirrorInvoiceAudit(
  tenant: {
    clinicId: string;
    profileId: string;
    email: string | null;
    schemaName?: string | null;
  },
  action: string,
  invoiceId: string,
  oldValues: InvoiceHistorySnapshot | null,
  newValues: InvoiceHistorySnapshot | null,
) {
  try {
    await runWithTenantSchema(tenant.schemaName, () =>
      auditService.logChange(tenant.clinicId, action, {
        actorId: tenant.profileId,
        actorEmail: tenant.email ?? null,
        entityType: "invoice",
        entityId: invoiceId,
        oldValues: oldValues as Record<string, unknown> | null,
        newValues: newValues as Record<string, unknown> | null,
      }),
    );
  } catch {
    // Non-fatal: invoice_history holds the canonical invoice audit trail.
  }
}

type PolicyWithProvider = {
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

function toProviderDeductionRules(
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
async function findEligiblePolicy(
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

// ---------------------------------------------------------------------------
// Billing / Prescription Item Catalog CRUD
// ---------------------------------------------------------------------------

export async function getBillingCatalogItems(options?: {
  activeOnly?: boolean;
}): Promise<BillingCatalogItemRow[]> {
  const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

  const rows = await db.billing_catalog_items.findMany({
    where: {
      clinic_id: tenant.clinicId,
      deleted_at: null,
      ...(options?.activeOnly ? { is_active: true } : {}),
    },
    orderBy: [{ category: "asc" }, { name_en: "asc" }],
  });

  return rows.map((row) => ({
    id: row.id,
    clinic_id: row.clinic_id,
    name_en: row.name_en,
    name_ar: row.name_ar,
    category: row.category as BillingItemCategory,
    price: Number(row.price),
    description: row.description,
    is_active: row.is_active,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }));
}

export async function createBillingCatalogItem(data: BillingCatalogItemData) {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);
    const parsed = billingCatalogItemSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Invalid item data." };
    }

    const created = await db.billing_catalog_items.create({
      data: {
        id: randomUUID(),
        clinic_id: tenant.clinicId,
        name_en: parsed.data.name_en,
        name_ar: parsed.data.name_ar,
        category: parsed.data.category,
        price: parsed.data.price,
        description: parsed.data.description || null,
        is_active: parsed.data.is_active,
        created_by: tenant.profileId,
      },
    });

    revalidateBillingPages();
    return { success: true as const, id: created.id };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to create catalog item.",
    };
  }
}

export async function updateBillingCatalogItem(
  id: string,
  data: BillingCatalogItemData,
) {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);
    const parsed = billingCatalogItemSchema.safeParse(data);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Invalid item data." };
    }

    const { count } = await db.billing_catalog_items.updateMany({
      where: { id, clinic_id: tenant.clinicId, deleted_at: null },
      data: {
        name_en: parsed.data.name_en,
        name_ar: parsed.data.name_ar,
        category: parsed.data.category,
        price: parsed.data.price,
        description: parsed.data.description || null,
        is_active: parsed.data.is_active,
        updated_at: new Date(),
      },
    });

    if (count === 0) return { error: "Catalog item not found." };

    revalidateBillingPages();
    return { success: true as const };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to update catalog item.",
    };
  }
}

export async function toggleBillingCatalogItemStatus(
  id: string,
  isActive: boolean,
) {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

    const { count } = await db.billing_catalog_items.updateMany({
      where: { id, clinic_id: tenant.clinicId, deleted_at: null },
      data: { is_active: isActive, updated_at: new Date() },
    });

    if (count === 0) return { error: "Catalog item not found." };

    revalidateBillingPages();
    return { success: true as const };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to update item status.",
    };
  }
}

// ---------------------------------------------------------------------------
// Insurance Deduction Preview
// ---------------------------------------------------------------------------

/**
 * What insurance would deduct from a gross amount or categorized items for this
 * patient — used by the create/edit invoice dialogs for a live preview.
 */
export async function getInsuranceDeductionPreview(
  patientId: string,
  grossOrItems: number | DeductionPreviewLineInput[],
  policyId?: string,
  itemsArg?: DeductionPreviewLineInput[],
): Promise<DeductionPreview> {
  const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

  const items: DeductionPreviewLineInput[] = Array.isArray(grossOrItems)
    ? grossOrItems
    : itemsArg && itemsArg.length > 0
      ? itemsArg
      : [{ category: "other", quantity: 1, unit_price: grossOrItems }];

  const policy = await findEligiblePolicy(
    db,
    tenant.clinicId,
    patientId,
    policyId,
  );
  if (!policy) return null;

  const provider = policy.insurance_providers;
  const rules = toProviderDeductionRules(provider);
  const computed = computeCategoryDeductions(rules, items);
  if (computed.gross <= 0) return null;

  return {
    patient_insurance_id: policy.id,
    provider_name: provider.name,
    deduction_type: rules.deduction_type,
    deduction_value: rules.deduction_value,
    remaining_visits: remainingVisits(
      provider.covered_visits,
      policy.visits_used,
    ),
    gross: computed.gross,
    deduction: computed.deduction,
    net: computed.net,
    breakdown: computed.breakdown,
  };
}

// ---------------------------------------------------------------------------
// Invoice Creation & Editing (Invoices are never deleted)
// ---------------------------------------------------------------------------

/**
 * Create an invoice with line items; when insurance applies, atomically record
 * the insurer's share as a submitted claim (with category-aware deduction) and
 * consume one covered visit.
 */
export async function createInvoice(
  data: CreateInvoiceData,
): Promise<CreateInvoiceResult> {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

    const result = createInvoiceSchema.safeParse(data);
    if (!result.success) {
      return { error: result.error.issues[0]?.message ?? "Invalid input." };
    }
    const parsed = result.data;

    const patient = await db.patients.findFirst({
      where: { id: parsed.patient_id, clinic_id: tenant.clinicId },
      select: { id: true, status: true, deleted_at: true },
    });
    if (!patient) return { error: "Patient not found." };
    const statusError = getInvoicePatientStatusError(patient);
    if (statusError) return { error: statusError };

    if (parsed.appointment_id) {
      const appointment = await db.appointments.findFirst({
        where: {
          id: parsed.appointment_id,
          clinic_id: tenant.clinicId,
          patient_id: parsed.patient_id,
          deleted_at: null,
        },
        select: { id: true, doctor_id: true },
      });
      if (!appointment) {
        return { error: "Appointment not found for this patient." };
      }
      if (
        tenant.role === "doctor" &&
        appointment.doctor_id !== tenant.profileId
      ) {
        return {
          error: "Unauthorized: appointment is assigned to another doctor.",
        };
      }

      const existingForAppointment = await db.invoices.findFirst({
        where: {
          clinic_id: tenant.clinicId,
          appointment_id: parsed.appointment_id,
          status: { not: "cancelled" },
          deleted_at: null,
        },
        select: { id: true, status: true },
      });

      if (existingForAppointment) {
        if (existingForAppointment.status === "paid") {
          return {
            error:
              "An invoice for this appointment has already been paid. Edit the existing invoice instead.",
          };
        }
        return updateInvoiceItems({
          invoice_id: existingForAppointment.id,
          apply_insurance: parsed.apply_insurance,
          items: parsed.items.map((it) => ({
            ...it,
            category: it.category ?? ("other" as BillingItemCategory),
          })),
        });
      }
    }

    const gross = round2(
      parsed.items.reduce(
        (sum, item) => sum + item.quantity * item.unit_price,
        0,
      ),
    );
    if (gross <= 0) {
      return { error: "Invoice total must be greater than zero." };
    }

    const outcome = await db.$transaction(async (tx) => {
      const invoiceId = randomUUID();

      await tx.invoices.create({
        data: {
          id: invoiceId,
          clinic_id: tenant.clinicId,
          branch_id: tenant.branchId ?? null,
          patient_id: parsed.patient_id,
          appointment_id: parsed.appointment_id ?? null,
          created_by: tenant.profileId,
          invoice_type: parsed.invoice_type || "visit",
          invoice_number: `INV-${invoiceId.slice(0, 8).toUpperCase()}`,
          total_amount: gross,
          status: "issued",
        },
      });

      const createdItems = parsed.items.map((item) => ({
        id: randomUUID(),
        invoice_id: invoiceId,
        clinic_id: tenant.clinicId,
        catalog_item_id: item.catalog_item_id || null,
        category: item.category ?? ("other" as BillingItemCategory),
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        total_price: round2(item.quantity * item.unit_price),
      }));

      await tx.invoice_items.createMany({
        data: createdItems,
      });

      let deduction = 0;
      if (parsed.apply_insurance) {
        const policy = await findEligiblePolicy(
          tx,
          tenant.clinicId,
          parsed.patient_id,
          parsed.patient_insurance_id,
        );

        if (policy) {
          const rules = toProviderDeductionRules(policy.insurance_providers);
          const computed = computeCategoryDeductions(
            rules,
            parsed.items.map((it) => ({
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
                clinic_id: tenant.clinicId,
                patient_id: parsed.patient_id,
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
        status: "issued",
        totalAmount: gross,
        insuranceDeduction: deduction,
        paidAmount: 0,
        items: createdItems,
      });

      await tx.invoice_history.create({
        data: {
          clinic_id: tenant.clinicId,
          invoice_id: invoiceId,
          action: "created",
          changed_by: tenant.profileId,
          changed_by_name: tenant.fullName ?? null,
          changed_by_role: tenant.role,
          reason: null,
          previous_data: undefined,
          new_data: snapshot as unknown as Prisma.InputJsonValue,
        },
      });

      return { invoiceId, deduction, snapshot };
    });

    await mirrorInvoiceAudit(
      tenant,
      "invoice.created",
      outcome.invoiceId,
      null,
      outcome.snapshot,
    );

    revalidateBillingPages();
    revalidatePath(`/doctor/patients/${parsed.patient_id}`);

    return {
      success: true,
      invoice_id: outcome.invoiceId,
      gross,
      deduction: outcome.deduction,
      net: round2(gross - outcome.deduction),
    };
  } catch (error) {
    if ((error as { code?: string })?.code === "P2002") {
      return {
        error:
          "An active invoice already exists for this appointment. Please edit the existing invoice instead.",
      };
    }
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to create invoice.",
    };
  }
}

/**
 * Mark an invoice as paid, recording a corresponding payment row for the
 * patient's remaining net payable amount and appending to `invoice_history`.
 */
export async function markInvoiceAsPaid(
  data: MarkInvoicePaidData,
): Promise<MarkInvoicePaidResult> {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

    const parsedResult = markInvoicePaidSchema.safeParse(data);
    if (!parsedResult.success) {
      return {
        error: parsedResult.error.issues[0]?.message ?? "Invalid input.",
      };
    }
    const parsed = parsedResult.data;

    const existing = await db.invoices.findFirst({
      where: { id: parsed.invoice_id, clinic_id: tenant.clinicId },
      include: {
        invoice_items: {
          where: { deleted_at: null },
          orderBy: { updated_at: "asc" },
        },
        payments: {
          where: { deleted_at: null },
        },
        insurance_claims: true,
      },
    });

    if (!existing) {
      return { error: "Invoice not found." };
    }
    if (existing.status === "paid") {
      return { error: "Invoice is already marked as paid." };
    }
    if (existing.status === "cancelled") {
      return { error: "Cannot mark a cancelled invoice as paid." };
    }

    const gross = round2(Number(existing.total_amount || 0));
    const deduction = round2(
      existing.insurance_claims.reduce(
        (sum, claim) => sum + Number(claim.claim_amount || 0),
        0,
      ),
    );
    const net = round2(Math.max(0, gross - deduction));
    const alreadyPaid = round2(
      existing.payments
        .filter((p) => p.status === "paid")
        .reduce((sum, p) => sum + Number(p.amount || 0), 0),
    );
    const remainingDue = round2(Math.max(0, net - alreadyPaid));
    const totalPaidAfter = round2(alreadyPaid + remainingDue);

    const mappedItems = existing.invoice_items.map((item) => ({
      catalog_item_id: item.catalog_item_id ?? null,
      category: (item.category as BillingItemCategory) ?? "other",
      description: item.description || "",
      quantity: Number(item.quantity || 1),
      unit_price: Number(item.unit_price || 0),
      total_price: Number(item.total_price || 0),
    }));

    const beforeSnapshot = buildInvoiceSnapshot({
      status: existing.status,
      totalAmount: gross,
      insuranceDeduction: deduction,
      paidAmount: alreadyPaid,
      items: mappedItems,
    });

    const afterSnapshot = buildInvoiceSnapshot({
      status: "paid",
      totalAmount: gross,
      insuranceDeduction: deduction,
      paidAmount: totalPaidAfter,
      items: mappedItems,
      paymentMethod: parsed.payment_method,
      paymentAmount: remainingDue,
    });

    const now = new Date();

    await db.$transaction(async (tx) => {
      if (remainingDue > 0 || alreadyPaid === 0) {
        await tx.payments.create({
          data: {
            id: randomUUID(),
            invoice_id: existing.id,
            clinic_id: tenant.clinicId,
            amount: remainingDue,
            payment_method: parsed.payment_method,
            status: "paid",
            paid_at: now,
          },
        });
      }

      await tx.invoices.update({
        where: { id: existing.id },
        data: {
          status: "paid",
          updated_at: now,
        },
      });

      await tx.invoice_history.create({
        data: {
          clinic_id: tenant.clinicId,
          invoice_id: existing.id,
          action: "marked_paid",
          changed_by: tenant.profileId,
          changed_by_name: tenant.fullName ?? null,
          changed_by_role: tenant.role,
          reason: parsed.notes || null,
          previous_data: beforeSnapshot as unknown as Prisma.InputJsonValue,
          new_data: afterSnapshot as unknown as Prisma.InputJsonValue,
        },
      });
    });

    await mirrorInvoiceAudit(
      tenant,
      "invoice.marked_paid",
      existing.id,
      beforeSnapshot,
      afterSnapshot,
    );

    revalidateBillingPages();
    if (existing.patient_id) {
      revalidatePath(`/doctor/patients/${existing.patient_id}`);
    }

    return {
      success: true,
      invoice_id: existing.id,
      paid_amount: remainingDue,
      total_paid: totalPaidAfter,
    };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to mark invoice as paid.",
    };
  }
}

/**
 * Edit an existing invoice's line items. Invoices cannot be deleted.
 * Once `paid`, only the practitioner who created the invoice may edit it
 * (with a mandatory edit reason), preserving existing payments and recording
 * full before/after history.
 */
export async function updateInvoiceItems(
  data: UpdateInvoiceItemsData,
): Promise<CreateInvoiceResult> {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

    const parsedResult = updateInvoiceItemsSchema.safeParse(data);
    if (!parsedResult.success) {
      return {
        error: parsedResult.error.issues[0]?.message ?? "Invalid input.",
      };
    }
    const parsed = parsedResult.data;

    const existing = await db.invoices.findFirst({
      where: { id: parsed.invoice_id, clinic_id: tenant.clinicId },
      include: {
        invoice_items: {
          where: { deleted_at: null },
          orderBy: { updated_at: "asc" },
        },
        payments: {
          where: { deleted_at: null },
        },
        insurance_claims: true,
      },
    });
    if (!existing) {
      return { error: "Invoice not found." };
    }
    if (existing.status === "cancelled") {
      return {
        error: "Cannot edit items on a cancelled invoice.",
      };
    }

    const isPaidEdit = existing.status === "paid";
    if (isPaidEdit) {
      if (!canEditInvoice(existing, tenant)) {
        return {
          error:
            "Only the doctor who created this invoice can edit it after payment.",
        };
      }
      if (!parsed.edit_reason || parsed.edit_reason.trim().length < 3) {
        return {
          error:
            "An edit reason (at least 3 characters) is required when modifying a paid invoice.",
        };
      }
    }

    const gross = round2(
      parsed.items.reduce(
        (sum, item) => sum + item.quantity * item.unit_price,
        0,
      ),
    );
    if (gross <= 0) {
      return { error: "Invoice total must be greater than zero." };
    }

    const oldGross = round2(Number(existing.total_amount || 0));
    const oldDeduction = round2(
      existing.insurance_claims.reduce(
        (sum, claim) => sum + Number(claim.claim_amount || 0),
        0,
      ),
    );
    const existingPaid = round2(
      existing.payments
        .filter((p) => p.status === "paid")
        .reduce((sum, p) => sum + Number(p.amount || 0), 0),
    );

    const beforeSnapshot = buildInvoiceSnapshot({
      status: existing.status,
      totalAmount: oldGross,
      insuranceDeduction: oldDeduction,
      paidAmount: existingPaid,
      items: existing.invoice_items.map((item) => ({
        catalog_item_id: item.catalog_item_id ?? null,
        category: (item.category as BillingItemCategory) ?? "other",
        description: item.description || "",
        quantity: Number(item.quantity || 1),
        unit_price: Number(item.unit_price || 0),
        total_price: Number(item.total_price || 0),
      })),
    });

    const outcome = await db.$transaction(async (tx) => {
      // Remove existing line items and insert the updated list
      await tx.invoice_items.deleteMany({
        where: { invoice_id: existing.id, clinic_id: tenant.clinicId },
      });

      const updatedItems = parsed.items.map((item) => ({
        id: randomUUID(),
        invoice_id: existing.id,
        clinic_id: tenant.clinicId,
        catalog_item_id: item.catalog_item_id || null,
        category: item.category ?? ("other" as BillingItemCategory),
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        total_price: round2(item.quantity * item.unit_price),
      }));

      await tx.invoice_items.createMany({
        data: updatedItems,
      });

      await tx.invoices.update({
        where: { id: existing.id },
        data: {
          total_amount: gross,
          updated_at: new Date(),
        },
      });

      let deduction = 0;
      const existingClaim = existing.insurance_claims[0] ?? null;

      if (parsed.apply_insurance && existing.patient_id) {
        const policy = await findEligiblePolicy(
          tx,
          tenant.clinicId,
          existing.patient_id,
          existingClaim?.insurance_id ?? undefined,
          Boolean(existingClaim),
        );

        if (policy) {
          const rules = toProviderDeductionRules(policy.insurance_providers);
          const computed = computeCategoryDeductions(
            rules,
            parsed.items.map((it) => ({
              category: it.category ?? "other",
              quantity: it.quantity,
              unit_price: it.unit_price,
            })),
          );
          deduction = computed.deduction;

          if (existingClaim) {
            await tx.insurance_claims.update({
              where: { id: existingClaim.id },
              data: { claim_amount: deduction },
            });
          } else if (deduction > 0) {
            await tx.insurance_claims.create({
              data: {
                id: randomUUID(),
                clinic_id: tenant.clinicId,
                patient_id: existing.patient_id,
                insurance_id: policy.id,
                invoice_id: existing.id,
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
      } else if (!parsed.apply_insurance && existingClaim) {
        await tx.insurance_claims.update({
          where: { id: existingClaim.id },
          data: { claim_amount: 0 },
        });
      }

      const afterSnapshot = buildInvoiceSnapshot({
        status: existing.status,
        totalAmount: gross,
        insuranceDeduction: deduction,
        paidAmount: existingPaid,
        items: updatedItems,
      });

      await tx.invoice_history.create({
        data: {
          clinic_id: tenant.clinicId,
          invoice_id: existing.id,
          action: isPaidEdit ? "edited_after_paid" : "updated",
          changed_by: tenant.profileId,
          changed_by_name: tenant.fullName ?? null,
          changed_by_role: tenant.role,
          reason: parsed.edit_reason?.trim() || null,
          previous_data: beforeSnapshot as unknown as Prisma.InputJsonValue,
          new_data: afterSnapshot as unknown as Prisma.InputJsonValue,
        },
      });

      return { deduction, afterSnapshot };
    });

    await mirrorInvoiceAudit(
      tenant,
      isPaidEdit ? "invoice.edited_after_paid" : "invoice.updated",
      existing.id,
      beforeSnapshot,
      outcome.afterSnapshot,
    );

    revalidateBillingPages();
    if (existing.patient_id) {
      revalidatePath(`/doctor/patients/${existing.patient_id}`);
    }

    return {
      success: true,
      invoice_id: existing.id,
      gross,
      deduction: outcome.deduction,
      net: round2(gross - outcome.deduction),
    };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to update invoice items.",
    };
  }
}

/**
 * Fetch the chronological append-only history log for a single clinic invoice.
 */
export async function getInvoiceHistory(
  invoiceId: string,
): Promise<InvoiceHistoryEntry[]> {
  const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);

  const invoice = await db.invoices.findFirst({
    where: { id: invoiceId, clinic_id: tenant.clinicId },
    select: { id: true },
  });
  if (!invoice) return [];

  const entries = await db.invoice_history.findMany({
    where: { invoice_id: invoiceId, clinic_id: tenant.clinicId },
    orderBy: { created_at: "desc" },
  });

  return entries.map((entry) => ({
    id: entry.id,
    invoice_id: entry.invoice_id,
    action: entry.action,
    changed_by: entry.changed_by,
    changed_by_name: entry.changed_by_name,
    changed_by_role: entry.changed_by_role,
    reason: entry.reason,
    previous_data:
      (entry.previous_data as unknown as InvoiceHistorySnapshot | null) ?? null,
    new_data:
      (entry.new_data as unknown as InvoiceHistorySnapshot | null) ?? null,
    created_at: entry.created_at.toISOString(),
  }));
}

/**
 * Fetch complete invoice details for editing, PDF printing, WhatsApp, or Email.
 */
export async function getInvoiceDetails(
  invoiceId: string,
): Promise<InvoiceDetails | null> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  const invoice = await db.invoices.findFirst({
    where: { id: invoiceId, clinic_id: tenant.clinicId },
    include: {
      clinics: { select: { name: true, email: true, phone: true } },
      patients: {
        select: {
          id: true,
          first_name: true,
          last_name: true,
          phone: true,
          email: true,
          address: true,
        },
      },
      invoice_items: {
        where: { deleted_at: null },
        orderBy: { updated_at: "asc" },
      },
      payments: {
        where: { deleted_at: null },
      },
      insurance_claims: {
        include: {
          patient_insurances: {
            include: {
              insurance_providers: { select: { name: true } },
            },
          },
        },
      },
    },
  });

  if (!invoice) return null;

  const gross = round2(Number(invoice.total_amount || 0));
  const deduction = round2(
    invoice.insurance_claims.reduce(
      (sum, claim) => sum + Number(claim.claim_amount || 0),
      0,
    ),
  );
  const net = round2(Math.max(0, gross - deduction));
  const paid = round2(
    invoice.payments
      .filter((p) => p.status === "paid")
      .reduce((sum, p) => sum + Number(p.amount || 0), 0),
  );

  const firstClaim = invoice.insurance_claims[0];

  return {
    id: invoice.id,
    invoice_number:
      invoice.invoice_number || `INV-${invoice.id.slice(0, 8).toUpperCase()}`,
    invoice_type: invoice.invoice_type || "visit",
    status: invoice.status,
    total_amount: gross,
    insurance_deduction: deduction,
    net_amount: net,
    paid_amount: paid,
    created_at: invoice.created_at.toISOString(),
    currency: tenant.currency ?? DEFAULT_TENANT_CURRENCY,
    clinic: {
      name: invoice.clinics.name,
      email: invoice.clinics.email,
      phone: invoice.clinics.phone,
    },
    patient: invoice.patients
      ? {
          id: invoice.patients.id,
          first_name: invoice.patients.first_name,
          last_name: invoice.patients.last_name,
          phone: invoice.patients.phone,
          email: invoice.patients.email,
          address: invoice.patients.address,
        }
      : null,
    insurance_provider_name:
      firstClaim?.patient_insurances?.insurance_providers?.name ?? null,
    policy_number: firstClaim?.patient_insurances?.policy_number ?? null,
    items: invoice.invoice_items.map((item) => ({
      id: item.id,
      catalog_item_id: item.catalog_item_id ?? null,
      category: (item.category as BillingItemCategory) ?? "other",
      description: item.description || "",
      quantity: Number(item.quantity || 1),
      unit_price: Number(item.unit_price || 0),
      total_price: Number(item.total_price || 0),
    })),
  };
}

// ---------------------------------------------------------------------------
// Multi-Channel Invoice Delivery (WhatsApp & Email)
// ---------------------------------------------------------------------------

function formatInvoiceTextMessage(
  details: InvoiceDetails,
  locale: string = "en",
): string {
  const isAr = locale === "ar";
  const fmt = (amount: number) =>
    formatTenantCurrency(amount, details.currency, locale);
  const patientName = details.patient
    ? `${details.patient.first_name || ""} ${details.patient.last_name || ""}`.trim()
    : isAr
      ? "مريض"
      : "Patient";
  const dateStr = new Date(details.created_at).toLocaleDateString(
    isAr ? "ar-EG" : "en-US",
  );

  const itemLines = details.items
    .map(
      (item, idx) =>
        `${idx + 1}. ${item.description} (${item.quantity} × ${fmt(item.unit_price)}) = ${fmt(item.total_price)}`,
    )
    .join("\n");

  if (isAr) {
    return [
      `*${details.clinic.name}*`,
      `فاتورة رقم: ${details.invoice_number}`,
      `التاريخ: ${dateStr}`,
      `المريض: ${patientName}`,
      `---`,
      `*البنود:*`,
      itemLines,
      `---`,
      `الإجمالي: ${fmt(details.total_amount)}`,
      ...(details.insurance_deduction > 0
        ? [
            `خصم التأمين${details.insurance_provider_name ? ` (${details.insurance_provider_name})` : ""}: -${fmt(details.insurance_deduction)}`,
          ]
        : []),
      `*المبلغ المطلوب دفعه: ${fmt(details.net_amount)}*`,
    ].join("\n");
  }

  return [
    `*${details.clinic.name}*`,
    `Invoice #: ${details.invoice_number}`,
    `Date: ${dateStr}`,
    `Patient: ${patientName}`,
    `---`,
    `*Items:*`,
    itemLines,
    `---`,
    `Gross Total: ${fmt(details.total_amount)}`,
    ...(details.insurance_deduction > 0
      ? [
          `Insurance Deduction${details.insurance_provider_name ? ` (${details.insurance_provider_name})` : ""}: -${fmt(details.insurance_deduction)}`,
        ]
      : []),
    `*Net Payable: ${fmt(details.net_amount)}*`,
  ].join("\n");
}

/**
 * Send an invoice receipt to the patient's WhatsApp number.
 * Uses the configured WAHA gateway when online and logs to `whatsapp_messages`;
 * falls back to a `https://wa.me/<digits>?text=...` deep link when WAHA is not
 * connected so the user can always complete the send.
 */
export async function sendInvoiceWhatsApp(
  invoiceId: string,
  locale: string = "en",
): Promise<InvoiceDeliveryResult> {
  try {
    const tenant = await requireBillingRole();
  const db = getTenantDb(tenant.schemaName);
    const details = await getInvoiceDetails(invoiceId);
    if (!details) return { error: "Invoice not found." };

    const rawPhone = details.patient?.phone?.trim();
    if (!rawPhone) {
      return { error: "Patient does not have a phone number on file." };
    }

    const digits = rawPhone.replace(/\D/g, "");
    if (digits.length < 8) {
      return { error: "Patient phone number is invalid for WhatsApp." };
    }

    const text = formatInvoiceTextMessage(details, locale);
    const fallbackUrl = `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;

    try {
      await assertSessionConnected();
      const sent = await sendTextToPhone({ phone: rawPhone, text });
      await db.whatsapp_messages.create({
        data: {
          tenant_id: tenant.clinicId,
          group_id: randomUUID(),
          sender_id: tenant.profileId,
          sender_role: tenant.role,
          recipient_kind: "patient",
          recipient_id: details.patient?.id ?? null,
          recipient_role: "patient",
          to_phone: rawPhone,
          body: text,
          status: "sent",
          waha_message_id: sent.id,
          created_by: tenant.profileId,
        },
      });
      return {
        success: true,
        mode: "gateway",
        message: "Invoice sent via WhatsApp.",
      };
    } catch {
      return {
        success: true,
        mode: "fallback",
        fallbackUrl,
        message: "Opening WhatsApp with the invoice details.",
      };
    }
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to send invoice via WhatsApp.",
    };
  }
}

/**
 * Send an invoice receipt to the patient's email address.
 * Uses Resend API if `RESEND_API_KEY` is configured; otherwise returns a
 * pre-populated `mailto:` link fallback.
 */
export async function sendInvoiceEmail(
  invoiceId: string,
  locale: string = "en",
): Promise<InvoiceDeliveryResult> {
  try {
    await requireBillingRole();
    const details = await getInvoiceDetails(invoiceId);
    if (!details) return { error: "Invoice not found." };

    const email = details.patient?.email?.trim();
    if (!email) {
      return { error: "Patient does not have an email address on file." };
    }

    const isAr = locale === "ar";
    const subject = isAr
      ? `فاتورة ${details.invoice_number} - ${details.clinic.name}`
      : `Invoice ${details.invoice_number} from ${details.clinic.name}`;
    const plainBody = formatInvoiceTextMessage(details, locale).replace(
      /\*/g,
      "",
    );
    const fallbackUrl = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainBody)}`;

    const resendKey = process.env.RESEND_API_KEY;
    const fromEmail =
      process.env.EMAIL_FROM || "billing@notifications.clinic.app";

    if (resendKey) {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [email],
          subject,
          text: plainBody,
        }),
      });

      if (response.ok) {
        return {
          success: true,
          mode: "gateway",
          message: `Invoice emailed to ${email}.`,
        };
      }
    }

    return {
      success: true,
      mode: "fallback",
      fallbackUrl,
      message: "Opening your email client with the invoice details.",
    };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message
          ? error.message
          : "Failed to send invoice via email.",
    };
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
