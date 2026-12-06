"use server";

import { requireTenantInfo } from "@/lib/auth";
import { getTenantDb } from "@/lib/db/tenant-context";
import { requirePermission } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { findClinicDuplicate, duplicateMessage } from "@/lib/user-creation";
import { logClinicalAudit } from "@/lib/clinical-audit";
import { type CreateAppointmentWithPatientData } from "@/types/appointment.types";
import {
  createPatientSchema,
  type CreatePatientInput,
  type CreatePatientResult,
} from "@/types/patient.types";
import { COMPLETED_APPOINTMENT_LOCKED_ERROR } from "@/lib/appointments/date-filter";
import {
  createAppointmentForScope,
  registerPatientWithAppointmentForScope,
} from "@/lib/appointment-service";
import {
  ACTIVE_PATIENT_WHERE,
  NON_ARCHIVED_PATIENT_WHERE,
} from "@/lib/patient-status";
import type {
  BillingItemCategory,
  InvoiceListRow,
} from "@/types/billing.types";

export async function getDashboardStats() {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  const clinicId = tenant.clinicId;

  const [
    totalPatients,
    totalDoctors,
    todayAppointments,
    totalAppointments,
    pendingPayments,
    totalInsurances,
    recentAppointments,
  ] = await Promise.all([
    db.patients.count({ where: { clinic_id: clinicId } }),
    db.profiles.count({
      where: { tenant_id: clinicId, role: "doctor", status: "active" },
    }),
    db.appointments.count({
      where: {
        clinic_id: clinicId,
        appointment_date: {
          gte: new Date(new Date().setHours(0, 0, 0, 0)),
          lt: new Date(new Date().setHours(23, 59, 59, 999)),
        },
      },
    }),
    db.appointments.count({
      where: { clinic_id: clinicId },
    }),
    db.payments.count({
      where: {
        invoices: { clinic_id: clinicId },
        status: "pending",
      },
    }),
    db.insurance_providers.count({
      where: { clinic_id: clinicId, is_active: true },
    }),
    db.appointments.findMany({
      where: { clinic_id: clinicId },
      include: {
        patients: { select: { first_name: true, last_name: true } },
        profiles: { select: { full_name: true } },
      },
      orderBy: { appointment_date: "desc" },
      take: 50,
    }),
  ]);

  return {
    totalPatients,
    totalDoctors,
    todayAppointments,
    totalAppointments,
    pendingPayments,
    totalInsurances,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    recentAppointments: recentAppointments.map((a: any) => ({
      id: a.id,
      patientName:
        `${a.patients?.first_name || ""} ${a.patients?.last_name || ""}`.trim(),
      doctorName: a.profiles?.full_name || "Unassigned",
      date: a.appointment_date.toISOString(),
      status: a.status,
    })),
  };
}

export async function getPatients(
  search?: string,
  options?: { status?: string; includeArchived?: boolean },
) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("patient.read");

  const statusFilter = options?.status;
  const includeArchived = options?.includeArchived ?? false;

  const branchScope =
    tenant.branchId && tenant.branchLocked
      ? { branch_id: tenant.branchId }
      : {};

  const patients = await db.patients.findMany({
    where: {
      clinic_id: tenant.clinicId,
      ...branchScope,
      ...(statusFilter && statusFilter !== "all"
        ? { status: statusFilter }
        : includeArchived
          ? {}
          : { status: { not: "archived" } }),
      ...(search
        ? {
            OR: [
              { patient_number: { contains: search, mode: "insensitive" } },
              { first_name: { contains: search, mode: "insensitive" } },
              { middle_name: { contains: search, mode: "insensitive" } },
              { last_name: { contains: search, mode: "insensitive" } },
              { preferred_name: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              { phone: { contains: search, mode: "insensitive" } },
              { national_id: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: { created_at: "desc" },
    take: 150,
  });

  return patients;
}

function buildDisplayAddress(input: {
  address?: string | null;
  building_number?: string | null;
  street?: string | null;
  district?: string | null;
  city?: string | null;
  state_governorate?: string | null;
  country?: string | null;
}): string | null {
  const explicit = input.address?.trim();
  if (explicit) return explicit;
  const parts = [
    input.building_number,
    input.street,
    input.district,
    input.city,
    input.state_governorate,
    input.country,
  ]
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p));
  return parts.length > 0 ? parts.join(", ") : null;
}

export async function createPatient(
  data: CreatePatientInput,
): Promise<CreatePatientResult> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patient.create");

    const parsed = createPatientSchema.safeParse(data);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid patient data",
      };
    }

    const input = parsed.data;

    // Block duplicate patient records within the clinic (by email or phone).
    const duplicate = await findClinicDuplicate({
      clinicId: tenant.clinicId,
      email: input.email,
      phone: input.phone,
      db,
    });
    if (duplicate) {
      return { error: duplicateMessage(duplicate) };
    }

    const displayAddress = buildDisplayAddress(input);

    const patient = await db.patients.create({
      data: {
        clinic_id: tenant.clinicId,
        branch_id: tenant.branchId,
        first_name: input.first_name,
        last_name: input.last_name,
        email: input.email || null,
        phone: input.phone || null,
        gender: input.gender,
        date_of_birth: input.date_of_birth ? new Date(input.date_of_birth) : null,
        address: displayAddress,
        ...(input.middle_name ? { middle_name: input.middle_name } : {}),
        ...(input.preferred_name ? { preferred_name: input.preferred_name } : {}),
        ...(input.national_id ? { national_id: input.national_id } : {}),
        ...(input.nationality ? { nationality: input.nationality } : {}),
        ...(input.marital_status ? { marital_status: input.marital_status } : {}),
        ...(input.occupation ? { occupation: input.occupation } : {}),
        ...(input.blood_type ? { blood_type: input.blood_type } : {}),
        ...(input.secondary_phone ? { secondary_phone: input.secondary_phone } : {}),
        ...(input.preferred_contact_method
          ? { preferred_contact_method: input.preferred_contact_method }
          : {}),
        ...(input.preferred_language
          ? { preferred_language: input.preferred_language }
          : {}),
        ...(input.country ? { country: input.country } : {}),
        ...(input.state_governorate
          ? { state_governorate: input.state_governorate }
          : {}),
        ...(input.city ? { city: input.city } : {}),
        ...(input.district ? { district: input.district } : {}),
        ...(input.street ? { street: input.street } : {}),
        ...(input.building_number
          ? { building_number: input.building_number }
          : {}),
        ...(input.apartment_unit ? { apartment_unit: input.apartment_unit } : {}),
        ...(input.postal_code ? { postal_code: input.postal_code } : {}),
        ...(input.address_notes ? { address_notes: input.address_notes } : {}),
        ...(input.emergency_contact_name
          ? { emergency_contact_name: input.emergency_contact_name }
          : {}),
        ...(input.emergency_contact_relationship
          ? {
              emergency_contact_relationship:
                input.emergency_contact_relationship,
            }
          : {}),
        ...(input.emergency_contact_phone
          ? { emergency_contact_phone: input.emergency_contact_phone }
          : {}),
        ...(input.emergency_contact_alt_phone
          ? { emergency_contact_alt_phone: input.emergency_contact_alt_phone }
          : {}),
        ...(input.emergency_contact_notes
          ? { emergency_contact_notes: input.emergency_contact_notes }
          : {}),
        registered_by: tenant.profileId,
        registration_source: input.registration_source || "staff",
      },
    });

    await logClinicalAudit({
      clinicId: tenant.clinicId,
      schemaName: tenant.schemaName,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.created",
      entityType: "patient",
      entityId: patient.id,
      newValues: {
        patient_number: patient.patient_number,
        first_name: patient.first_name,
        last_name: patient.last_name,
        branch_id: patient.branch_id,
      },
    });

    revalidatePath("/admin/patients");
    revalidatePath("/staff/patients");
    return { success: true, patient };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

export async function updatePatient(
  id: string,
  data: {
    first_name?: string;
    last_name?: string;
    email?: string;
    phone?: string;
    gender?: string;
    date_of_birth?: string;
    address?: string;
  },
) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("patient.update");

  const patient = await db.patients.update({
    where: { id, clinic_id: tenant.clinicId },
    data: {
      first_name: data.first_name,
      last_name: data.last_name,
      email: data.email,
      phone: data.phone,
      gender: data.gender as "male" | "female" | "other" | undefined,
      date_of_birth: data.date_of_birth
        ? new Date(data.date_of_birth)
        : undefined,
      address: data.address,
    },
  });

  revalidatePath("/admin/patients");
  revalidatePath("/staff/patients");
  return patient;
}

export async function getDoctors() {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  return db.profiles.findMany({
    where: {
      tenant_id: tenant.clinicId,
      OR: [{ role: { in: ["doctor", "owner"] } }, { is_owner: true }],
    },
    orderBy: { created_at: "desc" },
  });
}

export async function getAppointments(filters?: {
  status?: string;
  date?: string;
}) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  const where: Record<string, unknown> = {
    clinic_id: tenant.clinicId,
    deleted_at: null,
  };

  if (filters?.status && filters.status !== "all") {
    where.status = filters.status;
  }

  if (filters?.date) {
    const date = new Date(filters.date);
    where.appointment_date = {
      gte: new Date(date.setHours(0, 0, 0, 0)),
      lt: new Date(date.setHours(23, 59, 59, 999)),
    };
  }

  return db.appointments.findMany({
    where,
    include: {
      patients: { select: { first_name: true, last_name: true, phone: true } },
      profiles: { select: { full_name: true, specialty: true } },
    },
    orderBy: { appointment_date: "desc" },
    take: 100,
  });
}

export async function createAppointment(data: {
  patient_id: string;
  doctor_id: string;
  appointment_date: string;
  notes?: string;
}) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("appointment.manage");

  const appointment = await createAppointmentForScope(tenant, data, db);

  revalidatePath("/admin/appointments");
  return appointment;
}

export async function updateAppointmentStatus(id: string, status: string) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("appointment.manage");

  const existing = await db.appointments.findFirst({
    where: { id, clinic_id: tenant.clinicId, deleted_at: null },
    select: { id: true, status: true },
  });

  if (!existing) {
    throw new Error("Appointment not found");
  }

  if (existing.status === "completed") {
    throw new Error(COMPLETED_APPOINTMENT_LOCKED_ERROR);
  }

  const nextStatus = status as
    | "scheduled"
    | "checked_in"
    | "completed"
    | "cancelled"
    | "no_show";

  const appointment = await db.appointments.update({
    where: { id, clinic_id: tenant.clinicId },
    data: {
      status: nextStatus,
      ...(nextStatus === "checked_in" && existing.status !== "checked_in"
        ? { checked_in_at: new Date() }
        : nextStatus === "scheduled" && existing.status === "checked_in"
          ? { checked_in_at: null }
          : {}),
    },
  });

  revalidatePath("/admin/appointments");
  return appointment;
}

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

export async function getInvoices(): Promise<InvoiceListRow[]> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  const invoices = await db.invoices.findMany({
    where: { clinic_id: tenant.clinicId },
    include: {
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
      appointments: {
        select: {
          id: true,
          appointment_date: true,
          status: true,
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
            select: { insurance_providers: { select: { name: true } } },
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
    take: 100,
  });

  return invoices.map((inv) => ({
    id: inv.id,
    clinic_id: inv.clinic_id,
    branch_id: inv.branch_id,
    patient_id: inv.patient_id,
    appointment_id: inv.appointment_id ?? null,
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
              ? {
                  name: claim.patient_insurances.insurance_providers.name,
                }
              : null,
          }
        : null,
    })),
    _count: {
      invoice_history: inv._count.invoice_history,
    },
  }));
}

export async function searchPatients(
  query: string,
  options?: { activeOnly?: boolean },
) {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);

  if (!query || query.length < 2) return [];

  const statusFilter = options?.activeOnly
    ? ACTIVE_PATIENT_WHERE
    : NON_ARCHIVED_PATIENT_WHERE;

  return db.patients.findMany({
    where: {
      clinic_id: tenant.clinicId,
      ...statusFilter,
      OR: [
        { first_name: { contains: query, mode: "insensitive" } },
        { last_name: { contains: query, mode: "insensitive" } },
        { phone: { contains: query, mode: "insensitive" } },
        { email: { contains: query, mode: "insensitive" } },
      ],
    },
    select: {
      id: true,
      first_name: true,
      last_name: true,
      email: true,
      phone: true,
    },
    take: 10,
  });
}

export async function registerPatientAndCreateAppointment(
  data: CreateAppointmentWithPatientData,
) {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("appointment.manage");

    const result = await registerPatientWithAppointmentForScope(tenant, data, db);
    if ("success" in result) {
      revalidatePath("/admin/appointments");
      revalidatePath("/admin/patients");
    }
    return result;
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}
