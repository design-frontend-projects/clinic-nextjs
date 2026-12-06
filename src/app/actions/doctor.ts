"use server";

import { buildAppointmentDateWhere } from "@/lib/appointments/date-filter";
import { getTenantDb, runWithTenantSchema } from "@/lib/db/tenant-context";
import { requireTenantInfo } from "@/lib/auth";
import { auditService } from "@/features/rbac/services/audit.service";
import { ensureAppointmentInvoiceInTx } from "@/lib/billing/invoice-service";
import type { BillingItemCategory } from "@/types/billing.types";
import type { BookingCatalogItemOption } from "@/types/booking.types";
import { DOCTOR_PAGE_ROLES } from "@/types/clinic.types";
import type { DoctorReview, DoctorReviewStats } from "@/types/review.types";
import { revalidatePath } from "next/cache";
import { z } from "zod";

export type DoctorAppointmentCatalogItem = BookingCatalogItemOption;

export interface AppointmentInvoiceSummary {
  id: string;
  invoice_number: string;
  status: string;
  created_by: string | null;
  patient_id: string | null;
  total_amount: number;
  insurance_deduction: number;
  net_amount: number;
  paid_amount: number;
  has_insurance_claim: boolean;
  items: {
    id: string;
    catalog_item_id: string | null;
    category: BillingItemCategory;
    description: string | null;
    quantity: number | null;
    unit_price: number | null;
  }[];
}

const CATALOG_ITEM_SELECT = {
  id: true,
  name_en: true,
  name_ar: true,
  category: true,
  price: true,
  description: true,
  is_active: true,
} as const;

function mapDoctorCatalogItem(row: {
  id: string;
  name_en: string;
  name_ar: string;
  category: string;
  price: unknown;
  description: string | null;
  is_active: boolean;
}): DoctorAppointmentCatalogItem {
  return {
    id: row.id,
    nameEn: row.name_en,
    nameAr: row.name_ar,
    category: row.category as BillingItemCategory,
    price: Number(row.price),
    description: row.description,
    isActive: row.is_active,
  };
}

/**
 * A practitioner is a role that sees appointments assigned to them personally
 * (`appointments.doctor_id === profileId`): doctors and clinic owners who also
 * practice. Kept in sync with `DOCTOR_PAGE_ROLES`.
 */
function isPractitioner(role: string): boolean {
  return (DOCTOR_PAGE_ROLES as readonly string[]).includes(role);
}

export async function getDoctorDashboardStats() {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized: Only practitioners can access this data");
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const endOfDay = new Date();
  endOfDay.setHours(23, 59, 59, 999);

  const [todayAppointments, pendingLabResults, recentPatients] =
    await Promise.all([
      db.appointments.findMany({
        where: {
          clinic_id: tenant.clinicId,
          doctor_id: tenant.profileId,
          appointment_date: {
            gte: today,
            lt: endOfDay,
          },
        },
        include: {
          patients: { select: { id: true, first_name: true, last_name: true } },
          billing_catalog_items: { select: CATALOG_ITEM_SELECT },
        },
        orderBy: { appointment_date: "asc" },
      }),
      db.lab_orders.count({
        where: {
          clinic_id: tenant.clinicId,
          doctor_id: tenant.profileId,
          status: {
            in: ["ordered", "in_progress", "received", "pending", "processing"],
          },
        },
      }),
      db.appointments.findMany({
        where: {
          clinic_id: tenant.clinicId,
          doctor_id: tenant.profileId,
          status: "completed",
        },
        include: {
          patients: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              phone: true,
            },
          },
        },
        orderBy: { appointment_date: "desc" },
        take: 5,
      }),
    ]);

  return {
    todayCount: todayAppointments.length,
    pendingLabCount: pendingLabResults,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    todayAppointments: todayAppointments.map((a: any) => ({
      id: a.id,
      patientId: a.patients?.id ?? null,
      patientName:
        `${a.patients?.first_name || ""} ${a.patients?.last_name || ""}`.trim(),
      date: a.appointment_date.toISOString(),
      status: a.status,
      notes: a.notes,
      catalogItem: a.billing_catalog_items
        ? mapDoctorCatalogItem(a.billing_catalog_items)
        : null,
    })),
    recentPatients: Array.from(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      new Set(recentPatients.map((a: any) => a.patients?.id)),
    )
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((id: any) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const apt = recentPatients.find((a: any) => a.patients?.id === id);
        return {
          id: apt?.patients?.id,
          name: `${apt?.patients?.first_name || ""} ${apt?.patients?.last_name || ""}`.trim(),
          phone: apt?.patients?.phone,
          lastVisit: apt?.appointment_date.toISOString(),
        };
      })
      .slice(0, 5),
  };
}

export interface DoctorAppointmentsFilter {
  /** Quick date scope. Ignored when a specific `date` or range is provided. */
  mode?: "today" | "upcoming" | "all";
  /** A specific calendar day (`YYYY-MM-DD` or ISO); overrides `mode`. */
  date?: string;
  /** Inclusive range start (`YYYY-MM-DD`). */
  from?: string;
  /** Inclusive range end (`YYYY-MM-DD`). */
  to?: string;
  /** Concrete appointment status; omit or "all" for no status filter. */
  status?: string;
  /** Search term matching patient name/phone, notes, or service name. */
  search?: string;
}

export async function getDoctorAppointments(filter?: DoctorAppointmentsFilter) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized");
  }

  const where: Record<string, unknown> = {
    clinic_id: tenant.clinicId,
    doctor_id: tenant.profileId,
    deleted_at: null,
  };

  const { mode = "all", date, from, to, status, search } = filter ?? {};

  const dateWhere = buildAppointmentDateWhere({
    mode,
    date,
    from,
    to,
    upcomingFromStartOfDay: true,
  });
  if (dateWhere) {
    where.appointment_date = dateWhere;
  }

  if (status && status !== "all") {
    where.status = status;
  }

  const trimmedSearch = search?.trim();
  if (trimmedSearch) {
    where.OR = [
      { notes: { contains: trimmedSearch, mode: "insensitive" } },
      {
        patients: {
          OR: [
            { first_name: { contains: trimmedSearch, mode: "insensitive" } },
            { last_name: { contains: trimmedSearch, mode: "insensitive" } },
            { phone: { contains: trimmedSearch, mode: "insensitive" } },
          ],
        },
      },
      {
        billing_catalog_items: {
          OR: [
            { name_en: { contains: trimmedSearch, mode: "insensitive" } },
            { name_ar: { contains: trimmedSearch, mode: "insensitive" } },
          ],
        },
      },
    ];
  }

  const orderDir =
    date || (!from && !to && mode !== "all") ? "asc" : "desc";

  const rows = await db.appointments.findMany({
    where,
    include: {
      patients: {
        select: {
          id: true,
          first_name: true,
          last_name: true,
          date_of_birth: true,
          gender: true,
        },
      },
      lab_orders: {
        select: {
          id: true,
          status: true,
        },
      },
      billing_catalog_items: {
        select: CATALOG_ITEM_SELECT,
      },
    },
    orderBy: { appointment_date: orderDir },
    take: 150,
  });

  return rows.map(({ billing_catalog_items, ...rest }) => ({
    ...rest,
    catalogItem: billing_catalog_items
      ? mapDoctorCatalogItem(billing_catalog_items)
      : null,
  }));
}

export async function getPatientDetails(
  patientId: string,
  appointmentId?: string,
) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  const patient = await db.patients.findUnique({
    where: {
      id: patientId,
      clinic_id: tenant.clinicId,
    },
  });

  if (!patient) throw new Error("Patient not found");

  const [history, prescriptions, labOrders, currentAppt] = await Promise.all([
    db.encounters.findMany({
      where: { patient_id: patientId, clinic_id: tenant.clinicId },
      include: {
        profiles: { select: { full_name: true } }, // doctor name
      },
      orderBy: { encounter_date: "desc" },
    }),
    db.prescriptions.findMany({
      where: { patient_id: patientId, clinic_id: tenant.clinicId },
      include: {
        prescription_items: {
          include: {
            medications: { select: { is_active: true } },
          },
        },
        profiles: { select: { full_name: true } },
      },
      orderBy: { issued_at: "desc" },
    }),
    db.lab_orders.findMany({
      where: { patient_id: patientId, clinic_id: tenant.clinicId },
      include: {
        lab_results: true,
        confirmer: { select: { id: true, full_name: true } },
        profiles: { select: { id: true, full_name: true } },
        appointments: {
          select: {
            id: true,
            appointment_date: true,
            doctor_id: true,
            status: true,
          },
        },
      },
      orderBy: { created_at: "desc" },
    }),
    appointmentId && isPractitioner(tenant.role)
      ? db.appointments.findFirst({
          where: {
            id: appointmentId,
            clinic_id: tenant.clinicId,
            patient_id: patientId,
            doctor_id: tenant.profileId,
            status: "checked_in",
            deleted_at: null,
          },
          select: {
            id: true,
            appointment_date: true,
            status: true,
            notes: true,
            billing_catalog_items: {
              select: CATALOG_ITEM_SELECT,
            },
          },
        })
      : Promise.resolve(null),
  ]);

  let currentAppointmentInvoice: AppointmentInvoiceSummary | null = null;
  if (currentAppt) {
    const activeInvoice = await db.invoices.findFirst({
      where: {
        clinic_id: tenant.clinicId,
        appointment_id: currentAppt.id,
        patient_id: patientId,
        status: { not: "cancelled" },
        deleted_at: null,
      },
      include: {
        invoice_items: {
          where: { deleted_at: null },
          orderBy: { updated_at: "asc" },
        },
        insurance_claims: true,
        payments: {
          where: { deleted_at: null },
        },
      },
      orderBy: { created_at: "desc" },
    });

    if (activeInvoice) {
      const gross = Math.round(Number(activeInvoice.total_amount || 0) * 100) / 100;
      const deduction =
        Math.round(
          activeInvoice.insurance_claims.reduce(
            (sum, c) => sum + Number(c.claim_amount || 0),
            0,
          ) * 100,
        ) / 100;
      const net = Math.round(Math.max(0, gross - deduction) * 100) / 100;
      const paid =
        Math.round(
          activeInvoice.payments
            .filter((p) => p.status === "paid")
            .reduce((sum, p) => sum + Number(p.amount || 0), 0) * 100,
        ) / 100;

      currentAppointmentInvoice = {
        id: activeInvoice.id,
        invoice_number:
          activeInvoice.invoice_number ||
          `INV-${activeInvoice.id.slice(0, 8).toUpperCase()}`,
        status: activeInvoice.status,
        created_by: activeInvoice.created_by ?? null,
        patient_id: activeInvoice.patient_id ?? null,
        total_amount: gross,
        insurance_deduction: deduction,
        net_amount: net,
        paid_amount: paid,
        has_insurance_claim: activeInvoice.insurance_claims.some(
          (c) => Number(c.claim_amount || 0) > 0,
        ),
        items: activeInvoice.invoice_items.map((item) => ({
          id: item.id,
          catalog_item_id: item.catalog_item_id ?? null,
          category: (item.category as BillingItemCategory) ?? "other",
          description: item.description ?? null,
          quantity: item.quantity ?? 1,
          unit_price: Number(item.unit_price ?? 0),
        })),
      };
    }
  }

  return {
    patient,
    history,
    prescriptions,
    labOrders,
    currentDoctorProfileId: tenant.profileId,
    currentDoctorName: tenant.fullName,
    currentDoctorRole: tenant.role,
    clinicName: tenant.clinicName,
    canConfirmAllPatientLabs: Boolean(currentAppt),
    isReadOnly: !currentAppt,
    currentAppointment: currentAppt
      ? {
          id: currentAppt.id,
          appointmentDate: currentAppt.appointment_date.toISOString(),
          status: currentAppt.status,
          notes: currentAppt.notes,
          catalogItem: currentAppt.billing_catalog_items
            ? mapDoctorCatalogItem(currentAppt.billing_catalog_items)
            : null,
        }
      : null,
    currentAppointmentInvoice,
  };
}

const createEncounterSchema = z.object({
  appointment_id: z
    .string({
      error: "An active appointment is required to record an encounter",
    })
    .uuid("An active appointment is required to record an encounter"),
  notes: z.string().trim().min(5, "Visit notes are required"),
  diagnosis: z.string().trim().optional(),
  treatment_plan: z.string().trim().optional(),
  locale: z.enum(["en", "ar"]).optional(),
});

export type EncounterAutoInvoiceResult =
  | {
      status: "created";
      invoiceId: string;
      invoiceNumber: string;
      invoiceStatus: "issued" | "draft";
    }
  | {
      status: "existing";
      invoiceId: string;
      invoiceNumber: string;
      invoiceStatus: string;
    }
  | {
      status: "skipped";
    };

export async function createEncounter(
  patientId: string,
  data: {
    appointment_id?: string;
    notes: string;
    diagnosis?: string;
    treatment_plan?: string;
    locale?: "en" | "ar";
  },
) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized");
  }

  const parsed = createEncounterSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid encounter data");
  }
  const input = parsed.data;

  const appointment = await db.appointments.findFirst({
    where: {
      id: input.appointment_id,
      clinic_id: tenant.clinicId,
      patient_id: patientId,
      doctor_id: tenant.profileId,
    },
    select: {
      id: true,
      status: true,
      branch_id: true,
      billing_catalog_items: {
        select: CATALOG_ITEM_SELECT,
      },
      patients: {
        select: {
          id: true,
          status: true,
          deleted_at: true,
        },
      },
    },
  });

  if (!appointment) {
    throw new Error("Active appointment not found");
  }

  if (["completed", "cancelled", "no_show"].includes(appointment.status)) {
    throw new Error(
      "Cannot record an encounter for a closed or completed appointment",
    );
  }

  if (appointment.status !== "checked_in") {
    throw new Error(
      "Patient must be checked in before recording an encounter",
    );
  }

  const { encounter, autoInvoiceOutcome } = await db.$transaction(
    async (tx) => {
      const createdEncounter = await tx.encounters.create({
        data: {
          clinic_id: tenant.clinicId,
          branch_id: appointment.branch_id ?? tenant.branchId,
          patient_id: patientId,
          doctor_id: tenant.profileId,
          appointment_id: appointment.id,
          encounter_date: new Date(),
          notes: input.notes,
          diagnosis: input.diagnosis || null,
        },
      });

      await tx.appointments.update({
        where: { id: appointment.id },
        data: { status: "completed" },
      });

      const invoiceOutcome = await ensureAppointmentInvoiceInTx(tx, {
        clinicId: tenant.clinicId,
        branchId: appointment.branch_id ?? tenant.branchId ?? null,
        appointmentId: appointment.id,
        patient: appointment.patients ?? { id: patientId, status: "active", deleted_at: null },
        bookedCatalogItem: appointment.billing_catalog_items ?? null,
        createdBy: tenant.profileId,
        createdByName: tenant.fullName ?? null,
        createdByRole: tenant.role,
        locale: input.locale ?? "en",
      });

      return {
        encounter: createdEncounter,
        autoInvoiceOutcome: invoiceOutcome,
      };
    },
  );

  if (autoInvoiceOutcome.status === "created") {
    try {
      await runWithTenantSchema(tenant.schemaName, () =>
        auditService.logChange(tenant.clinicId, "invoice.created", {
          actorId: tenant.profileId,
          actorEmail: tenant.email ?? null,
          entityType: "invoice",
          entityId: autoInvoiceOutcome.invoiceId,
          oldValues: null,
          newValues: autoInvoiceOutcome.snapshot as unknown as Record<string, unknown>,
        }),
      );
    } catch {
      // Non-fatal: invoice_history holds the canonical invoice audit trail.
    }
    revalidatePath("/admin/billing");
    revalidatePath("/doctor/billing");
    revalidatePath("/staff/billing");
    revalidatePath("/staff");
  }

  revalidatePath(`/admin/patients/${patientId}`);
  revalidatePath(`/doctor/patients/${patientId}`);
  revalidatePath("/doctor/appointments");
  revalidatePath("/doctor");

  const autoInvoice: EncounterAutoInvoiceResult =
    autoInvoiceOutcome.status === "created"
      ? {
          status: "created",
          invoiceId: autoInvoiceOutcome.invoiceId,
          invoiceNumber: autoInvoiceOutcome.invoiceNumber,
          invoiceStatus: autoInvoiceOutcome.invoiceStatus,
        }
      : autoInvoiceOutcome.status === "existing"
        ? {
            status: "existing",
            invoiceId: autoInvoiceOutcome.invoiceId,
            invoiceNumber: autoInvoiceOutcome.invoiceNumber,
            invoiceStatus: autoInvoiceOutcome.invoiceStatus,
          }
        : { status: "skipped" };

  return {
    ...encounter,
    autoInvoice,
  };
}

const createLabOrderSchema = z.object({
  appointment_id: z.string().uuid(),
  test_name: z.string().trim().min(1, "Test name is required"),
  external_lab_provider: z.string().trim().min(1).optional(),
});

export type CreateLabOrderInput = z.infer<typeof createLabOrderSchema>;

/**
 * Create a lab request tied to an appointment. Only doctors may call this, and
 * only for appointments that are NOT completed — a completed visit is closed for
 * new lab requests. Enforced server-side, not just in the UI.
 */
export async function createLabOrder(input: CreateLabOrderInput) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    return { error: "Unauthorized" };
  }

  const parsed = createLabOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const data = parsed.data;

  const appointment = await db.appointments.findFirst({
    where: {
      id: data.appointment_id,
      clinic_id: tenant.clinicId,
      doctor_id: tenant.profileId,
    },
    select: { id: true, status: true, patient_id: true, branch_id: true },
  });

  if (!appointment) {
    return { error: "Appointment not found" };
  }

  if (appointment.status === "completed") {
    return { error: "Cannot add a lab request for a completed appointment" };
  }

  if (appointment.status !== "checked_in") {
    return { error: "Patient must be checked in before requesting a lab order" };
  }

  const labOrder = await db.lab_orders.create({
    data: {
      clinic_id: tenant.clinicId,
      branch_id: appointment.branch_id ?? tenant.branchId,
      patient_id: appointment.patient_id,
      doctor_id: tenant.profileId,
      appointment_id: appointment.id,
      test_name: data.test_name,
      external_lab_provider: data.external_lab_provider ?? null,
      status: "ordered",
    },
  });

  revalidatePath(`/doctor/lab-orders`);
  revalidatePath(`/doctor/appointments`);
  revalidatePath(`/doctor/patients/${appointment.patient_id}`);
  return { success: true, labOrder };
}

/**
 * Lab orders raised by the current practitioner, newest first, for the
 * lab-orders list. Pass `appointmentId` to scope the list to a single
 * appointment (used by the "View Labs" deep-link from the appointments table).
 */
export async function getDoctorLabOrders(appointmentId?: string) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized");
  }

  return db.lab_orders.findMany({
    where: appointmentId
      ? {
          clinic_id: tenant.clinicId,
          appointment_id: appointmentId,
          OR: [
            { doctor_id: tenant.profileId },
            { appointments: { doctor_id: tenant.profileId } },
          ],
        }
      : {
          clinic_id: tenant.clinicId,
          doctor_id: tenant.profileId,
        },
    include: {
      patients: { select: { id: true, first_name: true, last_name: true } },
      appointments: {
        select: {
          id: true,
          appointment_date: true,
          status: true,
          doctor_id: true,
        },
      },
      profiles: { select: { id: true, full_name: true } },
      confirmer: { select: { id: true, full_name: true } },
      lab_results: {
        select: {
          id: true,
          result_file_url: true,
          result_data: true,
          received_at: true,
        },
      },
    },
    orderBy: { created_at: "desc" },
    take: 50,
  });
}

const confirmLabOrderSchema = z.object({
  lab_order_id: z.string().uuid("Invalid lab order ID"),
  doctor_notes: z
    .string()
    .trim()
    .max(2000, "Notes must be at most 2000 characters")
    .optional(),
  current_appointment_id: z.string().uuid().optional(),
});

export type ConfirmLabOrderInput = z.infer<typeof confirmLabOrderSchema>;

/**
 * Confirm receipt/review of a lab order and optionally record doctor clinical
 * notes. Allowed for the ordering/appointment doctor, or any practitioner
 * actively examining the same patient via a verified `current_appointment_id`.
 * Once confirmed, status stays locked as `confirmed` and only the confirming
 * doctor may update their notes.
 */
export async function confirmLabOrder(input: ConfirmLabOrderInput) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    return { error: "Unauthorized" };
  }

  const parsed = confirmLabOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const data = parsed.data;

  const labOrder = await db.lab_orders.findFirst({
    where: {
      id: data.lab_order_id,
      clinic_id: tenant.clinicId,
    },
    include: {
      appointments: { select: { id: true, doctor_id: true } },
    },
  });

  if (!labOrder) {
    return { error: "Lab order not found" };
  }

  if (labOrder.status === "cancelled") {
    return { error: "Cannot confirm a cancelled lab order" };
  }

  if (labOrder.status === "confirmed") {
    if (labOrder.confirmed_by !== tenant.profileId) {
      return {
        error:
          "Only the confirming doctor can update notes on a confirmed lab order",
      };
    }

    const updated = await db.lab_orders.update({
      where: { id: labOrder.id },
      data: {
        doctor_notes: data.doctor_notes || null,
      },
    });

    revalidatePath("/doctor");
    revalidatePath("/doctor/lab-orders");
    revalidatePath("/doctor/appointments");
    revalidatePath(`/doctor/patients/${labOrder.patient_id}`);
    return { success: true as const, labOrder: updated };
  }

  const isAssigned =
    labOrder.doctor_id === tenant.profileId ||
    labOrder.appointments?.doctor_id === tenant.profileId;

  if (!isAssigned) {
    if (!data.current_appointment_id) {
      return {
        error:
          "Unauthorized: only the assigned or currently examining doctor can confirm this lab order",
      };
    }

    const currentAppt = await db.appointments.findFirst({
      where: {
        id: data.current_appointment_id,
        clinic_id: tenant.clinicId,
        patient_id: labOrder.patient_id,
        doctor_id: tenant.profileId,
        status: { notIn: ["cancelled", "no_show"] },
      },
      select: { id: true },
    });

    if (!currentAppt) {
      return {
        error:
          "Unauthorized: only the assigned or currently examining doctor can confirm this lab order",
      };
    }
  }

  const updated = await db.lab_orders.update({
    where: { id: labOrder.id },
    data: {
      status: "confirmed",
      confirmed_at: new Date(),
      confirmed_by: tenant.profileId,
      doctor_notes: data.doctor_notes || null,
    },
  });

  revalidatePath("/doctor");
  revalidatePath("/doctor/lab-orders");
  revalidatePath("/doctor/appointments");
  revalidatePath(`/doctor/patients/${labOrder.patient_id}`);
  return { success: true as const, labOrder: updated };
}

export async function getDoctorPatients(search?: string) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized");
  }

  const patients = await db.patients.findMany({
    where: {
      clinic_id: tenant.clinicId,
      deleted_at: null,
      ...(search
        ? {
            OR: [
              { patient_number: { contains: search, mode: "insensitive" } },
              { first_name: { contains: search, mode: "insensitive" } },
              { last_name: { contains: search, mode: "insensitive" } },
              { phone: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    include: {
      encounters: {
        orderBy: { encounter_date: "desc" },
        take: 1,
      },
      appointments: {
        where: {
          doctor_id: tenant.profileId,
        },
        orderBy: { appointment_date: "desc" },
        take: 1,
      },
    },
    orderBy: { created_at: "desc" },
    take: 100,
  });

  return patients.map((p) => {
    const latestEncounter = p.encounters[0];
    const latestAppt = p.appointments[0];
    return {
      id: p.id,
      patient_number: p.patient_number,
      name: `${p.first_name || ""} ${p.last_name || ""}`.trim() || "Unnamed Patient",
      gender: p.gender,
      dob: p.date_of_birth ? p.date_of_birth.toISOString() : null,
      phone: p.phone || "—",
      email: p.email || "—",
      condition: latestEncounter?.diagnosis || "No diagnosis",
      last_visit: latestAppt?.appointment_date
        ? latestAppt.appointment_date.toISOString()
        : latestEncounter?.encounter_date
        ? latestEncounter.encounter_date.toISOString()
        : p.created_at.toISOString(),
    };
  });
}


/**
 * Aggregate rating summary for the current doctor's own approved reviews.
 * Scoped to the tenant + the doctor themself.
 */
export async function getDoctorReviewStats(): Promise<DoctorReviewStats> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized: Only practitioners can access this data");
  }

  const result = await db.appointment_reviews.aggregate({
    where: {
      clinic_id: tenant.clinicId,
      doctor_id: tenant.profileId,
      status: "approved",
    },
    _avg: { rating: true },
    _count: true,
  });

  return {
    average: Math.round((result._avg.rating ?? 0) * 10) / 10,
    count: result._count,
  };
}

/**
 * The current doctor's own approved reviews, most recently approved first.
 * Scoped to the tenant + the doctor themself.
 */
export async function getDoctorReviews(limit?: number): Promise<DoctorReview[]> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!isPractitioner(tenant.role)) {
    throw new Error("Unauthorized: Only practitioners can access this data");
  }

  const reviews = await db.appointment_reviews.findMany({
    where: {
      clinic_id: tenant.clinicId,
      doctor_id: tenant.profileId,
      status: "approved",
    },
    orderBy: { approved_at: "desc" },
    take: limit ?? 100,
    select: {
      id: true,
      rating: true,
      comment: true,
      created_at: true,
      approved_at: true,
      appointments: { select: { appointment_date: true } },
      patients: { select: { first_name: true, last_name: true } },
    },
  });

  return reviews.map((r) => ({
    id: r.id,
    rating: r.rating,
    comment: r.comment,
    created_at: (r.approved_at ?? r.created_at).toISOString(),
    appointment_date: r.appointments.appointment_date?.toISOString() ?? null,
    patient_name:
      [r.patients.first_name, r.patients.last_name].filter(Boolean).join(" ") ||
      "Patient",
  }));
}
