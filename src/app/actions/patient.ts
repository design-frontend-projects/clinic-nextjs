"use server";

import { getTenantDb, syncCoreTenantMembership } from "@/lib/db/tenant-context";
import { requireTenantInfo, getTenantInfo } from "@/lib/auth";
import { requirePermission } from "@/lib/permissions";
import { hasPermission as rbacHasPermission } from "@/lib/rbac";
import { logClinicalAudit } from "@/lib/clinical-audit";
import { createUserAccount, rollbackAuthUser } from "@/lib/invitations";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  findClinicDuplicate,
  duplicateMessage,
  generateTempPassword,
} from "@/lib/user-creation";
import { revalidatePath } from "next/cache";
import { requireCurrentPatient } from "@/lib/patient-auth";
import {
  patientAllergySchema,
  patientConditionSchema,
  patientGuardianSchema,
  patientSearchFiltersSchema,
  setPatientPasswordSchema,
  updatePatientSchema,
  type PatientAllergyInput,
  type PatientAllergyRow,
  type PatientConditionInput,
  type PatientConditionRow,
  type PatientGuardianInput,
  type PatientGuardianRow,
  type PatientOverview,
  type PatientOverviewPermissions,
  type PatientRow,
  type PatientSearchFilters,
  type PatientSearchResult,
  type SetPatientPasswordInput,
  type UpdatePatientInput,
} from "@/types/patient.types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: string): boolean {
  return UUID_RE.test(value);
}

async function safeCheckPermission(permissionName: string): Promise<boolean> {
  try {
    return await rbacHasPermission(permissionName);
  } catch {
    return false;
  }
}

function maskNationalId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length <= 4) return "****";
  return `${"*".repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}

function composeStructuredAddress(input: {
  address?: string | null;
  building_number?: string | null;
  street?: string | null;
  district?: string | null;
  city?: string | null;
  state_governorate?: string | null;
  country?: string | null;
}): string | null | undefined {
  if (
    input.address !== undefined &&
    input.address !== null &&
    input.address.trim() !== ""
  ) {
    return input.address.trim();
  }
  const hasAnyStructured =
    input.building_number !== undefined ||
    input.street !== undefined ||
    input.district !== undefined ||
    input.city !== undefined ||
    input.state_governorate !== undefined ||
    input.country !== undefined;
  if (!hasAnyStructured) {
    return input.address !== undefined ? null : undefined;
  }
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

function mapPatientRow(
  patient: {
    id: string;
    patient_number?: string | null;
    branch_id?: string | null;
    first_name: string | null;
    middle_name?: string | null;
    last_name: string | null;
    preferred_name?: string | null;
    email: string | null;
    phone: string | null;
    secondary_phone?: string | null;
    gender: string | null;
    date_of_birth: Date | null;
    national_id?: string | null;
    nationality?: string | null;
    marital_status?: string | null;
    occupation?: string | null;
    blood_type?: string | null;
    preferred_contact_method?: string | null;
    preferred_language?: string | null;
    phone_verified?: boolean;
    email_verified?: boolean;
    address: string | null;
    country?: string | null;
    state_governorate?: string | null;
    city?: string | null;
    district?: string | null;
    street?: string | null;
    building_number?: string | null;
    apartment_unit?: string | null;
    postal_code?: string | null;
    address_notes?: string | null;
    emergency_contact_name?: string | null;
    emergency_contact_relationship?: string | null;
    emergency_contact_phone?: string | null;
    emergency_contact_alt_phone?: string | null;
    emergency_contact_notes?: string | null;
    status?: string | null;
    archived_at?: Date | null;
    deceased_at?: Date | null;
    created_at: Date;
    profile_id: string | null;
  },
  options?: { canViewIdentifiers?: boolean; canViewSensitive?: boolean },
): PatientRow {
  const canViewIdentifiers = options?.canViewIdentifiers ?? true;
  const canViewSensitive = options?.canViewSensitive ?? true;

  return {
    id: patient.id,
    patient_number: patient.patient_number ?? null,
    branch_id: patient.branch_id ?? null,
    first_name: patient.first_name,
    middle_name: patient.middle_name ?? null,
    last_name: patient.last_name,
    preferred_name: patient.preferred_name ?? null,
    email: patient.email,
    phone: patient.phone,
    secondary_phone: patient.secondary_phone ?? null,
    gender: patient.gender,
    date_of_birth: patient.date_of_birth
      ? patient.date_of_birth.toISOString()
      : null,
    national_id: canViewIdentifiers
      ? (patient.national_id ?? null)
      : maskNationalId(patient.national_id),
    nationality: patient.nationality ?? null,
    marital_status: patient.marital_status ?? null,
    occupation: patient.occupation ?? null,
    blood_type: canViewSensitive ? (patient.blood_type ?? null) : null,
    preferred_contact_method: patient.preferred_contact_method ?? null,
    preferred_language: patient.preferred_language ?? null,
    phone_verified: patient.phone_verified ?? false,
    email_verified: patient.email_verified ?? false,
    address: patient.address,
    country: patient.country ?? null,
    state_governorate: patient.state_governorate ?? null,
    city: patient.city ?? null,
    district: patient.district ?? null,
    street: patient.street ?? null,
    building_number: patient.building_number ?? null,
    apartment_unit: patient.apartment_unit ?? null,
    postal_code: patient.postal_code ?? null,
    address_notes: patient.address_notes ?? null,
    emergency_contact_name: patient.emergency_contact_name ?? null,
    emergency_contact_relationship:
      patient.emergency_contact_relationship ?? null,
    emergency_contact_phone: patient.emergency_contact_phone ?? null,
    emergency_contact_alt_phone: patient.emergency_contact_alt_phone ?? null,
    emergency_contact_notes: canViewSensitive
      ? (patient.emergency_contact_notes ?? null)
      : null,
    status: patient.status ?? "active",
    archived_at: patient.archived_at ? patient.archived_at.toISOString() : null,
    deceased_at: patient.deceased_at ? patient.deceased_at.toISOString() : null,
    created_at: patient.created_at.toISOString(),
    profile_id: patient.profile_id,
  };
}

function revalidatePatientRoutes(patientId?: string): void {
  revalidatePath("/admin/patients");
  revalidatePath("/staff/patients");
  revalidatePath("/doctor/patients");
  if (patientId) {
    revalidatePath(`/doctor/patients/${patientId}`);
  }
}

/** The patient's own profile + patient record. */
export async function getMyPatientRecord() {
  const { tenant, patient } = await requireCurrentPatient();
  const db = getTenantDb(tenant.schemaName);

  const profile = await db.profiles.findUnique({
    where: { id: tenant.profileId },
    select: { id: true, full_name: true, email: true, phone: true, role: true },
  });

  return { profile, patient };
}

/** Upcoming appointments for the logged-in patient (today onward). */
export async function getMyUpcomingAppointments() {
  const { tenant, patient } = await requireCurrentPatient();
  const db = getTenantDb(tenant.schemaName);

  return db.appointments.findMany({
    where: {
      clinic_id: tenant.clinicId,
      patient_id: patient.id,
      appointment_date: { gte: new Date() },
    },
    include: {
      profiles: { select: { full_name: true, specialty: true } },
    },
    orderBy: { appointment_date: "asc" },
  });
}

/** Visit history: past encounters + past appointments for the patient. */
export async function getMyVisitHistory() {
  const { tenant, patient } = await requireCurrentPatient();
  const db = getTenantDb(tenant.schemaName);

  const [encounters, pastAppointments] = await Promise.all([
    db.encounters.findMany({
      where: { clinic_id: tenant.clinicId, patient_id: patient.id },
      include: { profiles: { select: { full_name: true, specialty: true } } },
      orderBy: { encounter_date: "desc" },
      take: 100,
    }),
    db.appointments.findMany({
      where: {
        clinic_id: tenant.clinicId,
        patient_id: patient.id,
        appointment_date: { lt: new Date() },
      },
      include: { profiles: { select: { full_name: true, specialty: true } } },
      orderBy: { appointment_date: "desc" },
      take: 100,
    }),
  ]);

  return { encounters, pastAppointments };
}

/**
 * Invite an existing patient (created without a login) to the portal: creates
 * their Supabase auth user, a `patient` profile, and links `patients.profile_id`.
 * Rolls back the auth user if the DB writes fail.
 */
export async function invitePatientToPortal(patientId: string) {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patient.update");

    const patient = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
    });

    if (!patient) return { error: "Patient not found." };
    if (patient.profile_id) {
      return { error: "This patient already has a portal account." };
    }
    if (!patient.email) {
      return { error: "This patient has no email address to invite." };
    }

    // Block duplicates within the clinic (another profile/patient with this
    // email or phone), excluding this patient's own record.
    const duplicate = await findClinicDuplicate({
      ...(tenant.schemaName ? { db } : {}),
      clinicId: tenant.clinicId,
      email: patient.email,
      phone: patient.phone,
      excludePatientId: patient.id,
    });
    if (duplicate) {
      return { error: duplicateMessage(duplicate) };
    }

    const fullName =
      `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim();

    let account;
    try {
      account = await createUserAccount({
        email: patient.email,
        metadata: {
          full_name: fullName,
          role: "patient",
          tenant_id: tenant.clinicId,
        },
      });
    } catch (inviteError) {
      return {
        error:
          inviteError instanceof Error
            ? inviteError.message
            : "Failed to create patient account",
      };
    }

    let createdProfileId: string | null = null;
    try {
      await db.$transaction(async (tx) => {
        const profile = await tx.profiles.upsert({
          where: { auth_user_id: account.user.id },
          update: {
            tenant_id: tenant.clinicId,
            full_name: fullName || null,
            email: patient.email,
            phone: patient.phone ?? null,
            role: "patient",
            status: "active",
            is_owner: false,
            is_profile_completed: false,
          },
          create: {
            auth_user_id: account.user.id,
            tenant_id: tenant.clinicId,
            full_name: fullName || null,
            email: patient.email,
            phone: patient.phone ?? null,
            role: "patient",
            status: "active",
            is_owner: false,
            is_profile_completed: false,
          },
        });
        createdProfileId = profile.id;

        await tx.patients.update({
          where: { id: patient.id },
          data: { profile_id: profile.id },
        });
      });

      if (tenant.coreTenantId && createdProfileId) {
        await syncCoreTenantMembership({
          authUserId: account.user.id,
          email: patient.email,
          fullName: fullName || null,
          phone: patient.phone ?? null,
          coreTenantId: tenant.coreTenantId,
          tenantProfileId: createdProfileId,
          role: "patient",
          status: "active",
        });
      }
    } catch (dbError) {
      console.error("Portal invite failed, rolling back auth user:", dbError);
      await rollbackAuthUser(account.user.id, tenant.schemaName);
      return { error: "Failed to link portal account. Rolled back." };
    }

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.portal_invited",
      entityType: "patient",
      entityId: patient.id,
      newValues: { email: patient.email },
    });

    revalidatePatientRoutes(patient.id);
    return { success: true, tempPassword: account.tempPassword };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

/** Convenience for the portal layout guard: is the current user a patient? */
export async function getCurrentPatientRole(): Promise<string | null> {
  const tenant = await getTenantInfo();
  return tenant?.role ?? null;
}

const PASSWORD_MANAGER_ROLES = ["owner", "doctor"] as const;

function isPatientPasswordManager(
  tenant: { is_owner?: boolean; role?: string | null } | null,
): boolean {
  if (!tenant) return false;
  return (
    Boolean(tenant.is_owner) ||
    PASSWORD_MANAGER_ROLES.includes(
      tenant.role as (typeof PASSWORD_MANAGER_ROLES)[number],
    )
  );
}

async function requirePatientPasswordManager() {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  if (!isPatientPasswordManager(tenant)) {
    throw new Error(
      "Forbidden: only owners and doctors can manage patient passwords.",
    );
  }
  return { tenant, db };
}

/** Client hint for whether the current user can reset/set patient passwords. */
export async function canManagePatientPasswords(): Promise<boolean> {
  try {
    const tenant = await getTenantInfo();
    return isPatientPasswordManager(tenant);
  } catch {
    return false;
  }
}

async function resolvePatientPermissions(): Promise<PatientOverviewPermissions> {
  const [
    canViewSensitive,
    canViewIdentifiers,
    canUpdate,
    canArchive,
    canRestore,
    canManageAllergies,
    canManageConditions,
    canManageGuardians,
    canManageContacts,
  ] = await Promise.all([
    safeCheckPermission("patients.view_sensitive"),
    safeCheckPermission("patients.view_identifiers"),
    safeCheckPermission("patients.update"),
    safeCheckPermission("patients.archive"),
    safeCheckPermission("patients.restore"),
    safeCheckPermission("patients.manage_allergies"),
    safeCheckPermission("patients.manage_conditions"),
    safeCheckPermission("patients.manage_guardians"),
    safeCheckPermission("patients.manage_contacts"),
  ]);

  return {
    canViewSensitive,
    canViewIdentifiers,
    canUpdate,
    canArchive,
    canRestore,
    canManageAllergies,
    canManageConditions,
    canManageGuardians,
    canManageContacts,
  };
}

/**
 * Paginated, clinic- and branch-scoped patient search with status filtering
 * and identifier masking when `patients.view_identifiers` is absent.
 */
export async function searchPatients(
  filters?: PatientSearchFilters,
): Promise<PatientSearchResult> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("patients.view");

  const parsed = patientSearchFiltersSchema.safeParse(filters ?? {});
  const clean = parsed.success ? parsed.data : {};
  const page = clean.page ?? 1;
  const pageSize = clean.pageSize ?? 25;
  const skip = (page - 1) * pageSize;

  const [canViewAllBranches, canViewIdentifiers, canViewSensitive] =
    await Promise.all([
      safeCheckPermission("patients.view_all_branches"),
      safeCheckPermission("patients.view_identifiers"),
      safeCheckPermission("patients.view_sensitive"),
    ]);

  const branchWhere =
    tenant.branchLocked && !canViewAllBranches && tenant.branchId
      ? { branch_id: tenant.branchId }
      : clean.branchId
        ? { branch_id: clean.branchId }
        : {};

  const statusWhere =
    clean.status === "all"
      ? {}
      : clean.status
        ? { status: clean.status }
        : { status: { not: "archived" } };

  const search = clean.search?.trim();
  const where = {
    clinic_id: tenant.clinicId,
    ...branchWhere,
    ...statusWhere,
    ...(search
      ? {
          OR: [
            {
              patient_number: {
                contains: search,
                mode: "insensitive" as const,
              },
            },
            { first_name: { contains: search, mode: "insensitive" as const } },
            { middle_name: { contains: search, mode: "insensitive" as const } },
            { last_name: { contains: search, mode: "insensitive" as const } },
            {
              preferred_name: {
                contains: search,
                mode: "insensitive" as const,
              },
            },
            { phone: { contains: search, mode: "insensitive" as const } },
            { email: { contains: search, mode: "insensitive" as const } },
            ...(canViewIdentifiers
              ? [
                  {
                    national_id: {
                      contains: search,
                      mode: "insensitive" as const,
                    },
                  },
                ]
              : []),
          ],
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    db.patients.findMany({
      where,
      orderBy: { created_at: "desc" },
      skip,
      take: pageSize,
    }),
    db.patients.count({ where }),
  ]);

  return {
    items: rows.map((row) =>
      mapPatientRow(row, { canViewIdentifiers, canViewSensitive }),
    ),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

/** Retrieve a single clinic-scoped patient record with permission-based masking. */
export async function getPatient(
  patientId: string,
): Promise<PatientRow | null> {
  if (!isValidUuid(patientId)) return null;
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("patients.view");

  const [canViewIdentifiers, canViewSensitive, canViewAllBranches] =
    await Promise.all([
      safeCheckPermission("patients.view_identifiers"),
      safeCheckPermission("patients.view_sensitive"),
      safeCheckPermission("patients.view_all_branches"),
    ]);

  const patient = await db.patients.findFirst({
    where: {
      id: patientId,
      clinic_id: tenant.clinicId,
      ...(tenant.branchLocked && !canViewAllBranches && tenant.branchId
        ? { branch_id: tenant.branchId }
        : {}),
    },
  });

  if (!patient) return null;

  if (canViewSensitive) {
    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.sensitive_accessed",
      entityType: "patient",
      entityId: patient.id,
    });
  }

  return mapPatientRow(patient, { canViewIdentifiers, canViewSensitive });
}

/** Retrieve full patient profile (demographics, allergies, conditions, guardians, insurance). */
export async function getPatientProfile(patientId: string) {
  const overview = await getPatientOverview(patientId);
  return overview;
}

/** Retrieve comprehensive patient clinical and audit history (clinic-scoped). */
export async function getPatientHistory(patientId: string) {
  if (!isValidUuid(patientId)) {
    throw new Error("Invalid patient ID.");
  }
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("patients.view");

  const patient = await db.patients.findFirst({
    where: { id: patientId, clinic_id: tenant.clinicId },
    select: { id: true },
  });
  if (!patient) {
    throw new Error("Patient not found.");
  }

  const [appointments, encounters, prescriptions, labOrders, auditLogs] =
    await Promise.all([
      db.appointments.findMany({
        where: { clinic_id: tenant.clinicId, patient_id: patientId },
        include: { profiles: { select: { full_name: true, specialty: true } } },
        orderBy: { appointment_date: "desc" },
        take: 100,
      }),
      db.encounters.findMany({
        where: { clinic_id: tenant.clinicId, patient_id: patientId },
        include: { profiles: { select: { full_name: true, specialty: true } } },
        orderBy: { encounter_date: "desc" },
        take: 100,
      }),
      db.prescriptions.findMany({
        where: { clinic_id: tenant.clinicId, patient_id: patientId },
        include: {
          prescription_items: true,
          profiles: { select: { full_name: true } },
        },
        orderBy: { issued_at: "desc" },
        take: 100,
      }),
      db.lab_orders.findMany({
        where: { clinic_id: tenant.clinicId, patient_id: patientId },
        include: { lab_results: true },
        orderBy: { created_at: "desc" },
        take: 100,
      }),
      db.audit_logs?.findMany
        ? db.audit_logs.findMany({
            where: {
              tenant_id: tenant.clinicId,
              entity_type: "patient",
              entity_id: patientId,
            },
            orderBy: { created_at: "desc" },
            take: 50,
          })
        : Promise.resolve([]),
    ]);

  return { appointments, encounters, prescriptions, labOrders, auditLogs };
}

/**
 * Update a clinic patient's demographics, contact info, structured address,
 * and emergency contact with RBAC, duplicate checks, and audit logging.
 */
export async function updatePatientRecord(
  patientId: string,
  input: UpdatePatientInput,
): Promise<{ success: true; patient: PatientRow } | { error: string }> {
  try {
    if (!isValidUuid(patientId)) {
      return { error: "Invalid patient ID." };
    }

    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.update");

    const parsed = updatePatientSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error:
          parsed.error.issues[0]?.message || "Invalid patient update data.",
      };
    }

    const data = parsed.data;
    const isContactEdit =
      data.phone !== undefined ||
      data.secondary_phone !== undefined ||
      data.email !== undefined ||
      data.address !== undefined ||
      data.street !== undefined ||
      data.city !== undefined ||
      data.district !== undefined ||
      data.state_governorate !== undefined ||
      data.country !== undefined;

    if (isContactEdit) {
      const canManageContacts = await safeCheckPermission(
        "patients.manage_contacts",
      );
      const canUpdateFallback = await safeCheckPermission("patients.update");
      if (!canManageContacts && !canUpdateFallback) {
        return {
          error:
            "Forbidden: Missing required permission (patients.manage_contacts)",
        };
      }
    }

    const existing = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
    });
    if (!existing) {
      return { error: "Patient not found." };
    }

    const normIncomingEmail =
      data.email !== undefined
        ? data.email.trim().toLowerCase() || null
        : undefined;
    const normExistingEmail = existing.email?.trim().toLowerCase() || null;
    const emailChanged =
      normIncomingEmail !== undefined &&
      normIncomingEmail !== normExistingEmail;

    if (existing.profile_id && emailChanged) {
      return {
        error:
          "Email address cannot be changed once a patient has a portal account.",
      };
    }

    const normIncomingPhone =
      data.phone !== undefined ? data.phone.trim() || null : undefined;
    const normExistingPhone = existing.phone?.trim() || null;
    const phoneChanged =
      normIncomingPhone !== undefined &&
      normIncomingPhone !== normExistingPhone;

    const emailToCheck =
      emailChanged && normIncomingEmail ? normIncomingEmail : undefined;
    const phoneToCheck =
      phoneChanged && normIncomingPhone ? normIncomingPhone : undefined;

    if (emailToCheck || phoneToCheck) {
      const duplicate = await findClinicDuplicate({
        ...(tenant.schemaName ? { db } : {}),
        clinicId: tenant.clinicId,
        email: emailToCheck,
        phone: phoneToCheck,
        excludePatientId: existing.id,
        excludeProfileId: existing.profile_id ?? undefined,
      });
      if (duplicate) {
        return { error: duplicateMessage(duplicate) };
      }
    }

    const [canViewIdentifiers, canViewSensitive] = await Promise.all([
      safeCheckPermission("patients.view_identifiers"),
      safeCheckPermission("patients.view_sensitive"),
    ]);

    const composedAddress = composeStructuredAddress({
      address: data.address,
      building_number: data.building_number ?? existing.building_number,
      street: data.street ?? existing.street,
      district: data.district ?? existing.district,
      city: data.city ?? existing.city,
      state_governorate: data.state_governorate ?? existing.state_governorate,
      country: data.country ?? existing.country,
    });

    const updatePayload: Record<string, unknown> = {};
    if (data.first_name !== undefined)
      updatePayload.first_name = data.first_name;
    if (data.middle_name !== undefined) {
      updatePayload.middle_name = data.middle_name || null;
    }
    if (data.last_name !== undefined) updatePayload.last_name = data.last_name;
    if (data.preferred_name !== undefined) {
      updatePayload.preferred_name = data.preferred_name || null;
    }
    if (!existing.profile_id && data.email !== undefined) {
      updatePayload.email = data.email || null;
    }
    if (data.phone !== undefined) updatePayload.phone = data.phone || null;
    if (data.secondary_phone !== undefined) {
      updatePayload.secondary_phone = data.secondary_phone || null;
    }
    if (data.gender !== undefined) updatePayload.gender = data.gender;
    if (data.date_of_birth !== undefined) {
      updatePayload.date_of_birth = data.date_of_birth
        ? new Date(data.date_of_birth)
        : null;
    }
    if (canViewIdentifiers && data.national_id !== undefined) {
      updatePayload.national_id = data.national_id || null;
    }
    if (data.nationality !== undefined) {
      updatePayload.nationality = data.nationality || null;
    }
    if (data.marital_status !== undefined) {
      updatePayload.marital_status = data.marital_status || null;
    }
    if (data.occupation !== undefined) {
      updatePayload.occupation = data.occupation || null;
    }
    if (canViewSensitive && data.blood_type !== undefined) {
      updatePayload.blood_type = data.blood_type || null;
    }
    if (data.preferred_contact_method !== undefined) {
      updatePayload.preferred_contact_method = data.preferred_contact_method;
    }
    if (data.preferred_language !== undefined) {
      updatePayload.preferred_language = data.preferred_language;
    }
    if (data.phone_verified !== undefined) {
      updatePayload.phone_verified = data.phone_verified;
    }
    if (data.email_verified !== undefined) {
      updatePayload.email_verified = data.email_verified;
    }
    if (composedAddress !== undefined) {
      updatePayload.address = composedAddress;
    }
    if (data.country !== undefined)
      updatePayload.country = data.country || null;
    if (data.state_governorate !== undefined) {
      updatePayload.state_governorate = data.state_governorate || null;
    }
    if (data.city !== undefined) updatePayload.city = data.city || null;
    if (data.district !== undefined)
      updatePayload.district = data.district || null;
    if (data.street !== undefined) updatePayload.street = data.street || null;
    if (data.building_number !== undefined) {
      updatePayload.building_number = data.building_number || null;
    }
    if (data.apartment_unit !== undefined) {
      updatePayload.apartment_unit = data.apartment_unit || null;
    }
    if (data.postal_code !== undefined) {
      updatePayload.postal_code = data.postal_code || null;
    }
    if (data.address_notes !== undefined) {
      updatePayload.address_notes = data.address_notes || null;
    }
    if (data.emergency_contact_name !== undefined) {
      updatePayload.emergency_contact_name =
        data.emergency_contact_name || null;
    }
    if (data.emergency_contact_relationship !== undefined) {
      updatePayload.emergency_contact_relationship =
        data.emergency_contact_relationship || null;
    }
    if (data.emergency_contact_phone !== undefined) {
      updatePayload.emergency_contact_phone =
        data.emergency_contact_phone || null;
    }
    if (data.emergency_contact_alt_phone !== undefined) {
      updatePayload.emergency_contact_alt_phone =
        data.emergency_contact_alt_phone || null;
    }
    if (canViewSensitive && data.emergency_contact_notes !== undefined) {
      updatePayload.emergency_contact_notes =
        data.emergency_contact_notes || null;
    }
    if (data.deceased_at !== undefined) {
      updatePayload.deceased_at = data.deceased_at
        ? new Date(data.deceased_at)
        : null;
      if (data.deceased_at) {
        updatePayload.status = "deceased";
      }
    }

    const profileUpdatePayload: {
      full_name?: string | null;
      phone?: string | null;
    } = {};
    if (existing.profile_id) {
      const nextFirst = (data.first_name ?? existing.first_name ?? "").trim();
      const nextLast = (data.last_name ?? existing.last_name ?? "").trim();
      const prevFirst = (existing.first_name ?? "").trim();
      const prevLast = (existing.last_name ?? "").trim();
      if (
        (data.first_name !== undefined && nextFirst !== prevFirst) ||
        (data.last_name !== undefined && nextLast !== prevLast)
      ) {
        profileUpdatePayload.full_name =
          `${nextFirst} ${nextLast}`.trim() || null;
      }
      if (phoneChanged) {
        profileUpdatePayload.phone = data.phone || null;
      }
    }

    const updated =
      existing.profile_id && Object.keys(profileUpdatePayload).length > 0
        ? await db.$transaction(async (tx) => {
            const updatedPatient = await tx.patients.update({
              where: { id: existing.id },
              data: updatePayload,
            });
            await tx.profiles.update({
              where: { id: existing.profile_id! },
              data: profileUpdatePayload,
            });
            return updatedPatient;
          })
        : await db.patients.update({
            where: { id: existing.id },
            data: updatePayload,
          });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.updated",
      entityType: "patient",
      entityId: existing.id,
      oldValues: {
        first_name: existing.first_name,
        last_name: existing.last_name,
        phone: existing.phone,
        email: existing.email,
      },
      newValues: {
        first_name: updated.first_name,
        last_name: updated.last_name,
        phone: updated.phone,
        email: updated.email,
        fields_updated: Object.keys(updatePayload),
      },
    });

    revalidatePatientRoutes(existing.id);

    return {
      success: true,
      patient: mapPatientRow(updated, { canViewIdentifiers, canViewSensitive }),
    };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "Failed to update patient.",
    };
  }
}

/**
 * Archive a patient without destroying clinical history (appointments,
 * encounters, prescriptions, lab orders, or body charts).
 */
export async function archivePatient(
  patientId: string,
  reason?: string,
): Promise<{ success: true; patient: PatientRow } | { error: string }> {
  try {
    if (!isValidUuid(patientId)) {
      return { error: "Invalid patient ID." };
    }
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.archive");

    const existing = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
    });
    if (!existing) {
      return { error: "Patient not found." };
    }
    if (existing.status === "archived") {
      return { error: "Patient is already archived." };
    }

    const updated = await db.patients.update({
      where: { id: existing.id },
      data: {
        status: "archived",
        archived_at: new Date(),
        archived_by: tenant.profileId,
      },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.archived",
      entityType: "patient",
      entityId: existing.id,
      oldValues: { status: existing.status },
      newValues: { status: "archived", reason: reason?.trim() || null },
    });

    revalidatePatientRoutes(existing.id);
    return { success: true, patient: mapPatientRow(updated) };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "Failed to archive patient.",
    };
  }
}

/** Restore an archived patient back to `active` status. */
export async function restorePatient(
  patientId: string,
): Promise<{ success: true; patient: PatientRow } | { error: string }> {
  try {
    if (!isValidUuid(patientId)) {
      return { error: "Invalid patient ID." };
    }
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.restore");

    const existing = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
    });
    if (!existing) {
      return { error: "Patient not found." };
    }

    const updated = await db.patients.update({
      where: { id: existing.id },
      data: {
        status: "active",
        archived_at: null,
        archived_by: null,
        deleted_at: null,
      },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.restored",
      entityType: "patient",
      entityId: existing.id,
      oldValues: { status: existing.status },
      newValues: { status: "active" },
    });

    revalidatePatientRoutes(existing.id);
    return { success: true, patient: mapPatientRow(updated) };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "Failed to restore patient.",
    };
  }
}

// ---------------------------------------------------------------------------
// Patient Child Tables: Allergies, Conditions, Guardians
// ---------------------------------------------------------------------------

export async function addPatientAllergy(
  patientId: string,
  input: PatientAllergyInput,
): Promise<{ success: true; allergy: PatientAllergyRow } | { error: string }> {
  try {
    if (!isValidUuid(patientId)) return { error: "Invalid patient ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_allergies");

    const parsed = patientAllergySchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid allergy data.",
      };
    }

    const patient = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
      select: { id: true },
    });
    if (!patient) return { error: "Patient not found." };

    const row = await db.patient_allergies.create({
      data: {
        clinic_id: tenant.clinicId,
        patient_id: patient.id,
        allergen: parsed.data.allergen,
        allergy_type: parsed.data.allergy_type,
        severity: parsed.data.severity,
        reaction: parsed.data.reaction || null,
        clinical_status: parsed.data.clinical_status,
        onset_date: parsed.data.onset_date
          ? new Date(parsed.data.onset_date)
          : null,
        notes: parsed.data.notes || null,
        recorded_by: tenant.profileId,
      },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.allergy_added",
      entityType: "patient",
      entityId: patient.id,
      newValues: {
        allergy_id: row.id,
        allergen: row.allergen,
        severity: row.severity,
      },
    });

    revalidatePatientRoutes(patient.id);
    return {
      success: true,
      allergy: {
        id: row.id,
        clinic_id: row.clinic_id,
        patient_id: row.patient_id,
        allergen: row.allergen,
        allergy_type: row.allergy_type,
        severity: row.severity,
        reaction: row.reaction,
        clinical_status: row.clinical_status,
        onset_date: row.onset_date ? row.onset_date.toISOString() : null,
        notes: row.notes,
        created_at: row.created_at.toISOString(),
      },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to add patient allergy.",
    };
  }
}

export async function updatePatientAllergy(
  allergyId: string,
  input: Partial<PatientAllergyInput>,
): Promise<{ success: true; allergy: PatientAllergyRow } | { error: string }> {
  try {
    if (!isValidUuid(allergyId)) return { error: "Invalid allergy ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_allergies");

    const parsed = patientAllergySchema.partial().safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid allergy data.",
      };
    }

    const existing = await db.patient_allergies.findFirst({
      where: { id: allergyId, clinic_id: tenant.clinicId },
    });
    if (!existing) return { error: "Allergy record not found." };

    const d = parsed.data;
    const row = await db.patient_allergies.update({
      where: { id: existing.id },
      data: {
        ...(d.allergen !== undefined ? { allergen: d.allergen } : {}),
        ...(d.allergy_type !== undefined
          ? { allergy_type: d.allergy_type }
          : {}),
        ...(d.severity !== undefined ? { severity: d.severity } : {}),
        ...(d.reaction !== undefined ? { reaction: d.reaction || null } : {}),
        ...(d.clinical_status !== undefined
          ? { clinical_status: d.clinical_status }
          : {}),
        ...(d.onset_date !== undefined
          ? { onset_date: d.onset_date ? new Date(d.onset_date) : null }
          : {}),
        ...(d.notes !== undefined ? { notes: d.notes || null } : {}),
      },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.allergy_updated",
      entityType: "patient",
      entityId: existing.patient_id,
      oldValues: {
        allergy_id: existing.id,
        severity: existing.severity,
        clinical_status: existing.clinical_status,
      },
      newValues: {
        allergy_id: row.id,
        severity: row.severity,
        clinical_status: row.clinical_status,
      },
    });

    revalidatePatientRoutes(existing.patient_id);
    return {
      success: true,
      allergy: {
        id: row.id,
        clinic_id: row.clinic_id,
        patient_id: row.patient_id,
        allergen: row.allergen,
        allergy_type: row.allergy_type,
        severity: row.severity,
        reaction: row.reaction,
        clinical_status: row.clinical_status,
        onset_date: row.onset_date ? row.onset_date.toISOString() : null,
        notes: row.notes,
        created_at: row.created_at.toISOString(),
      },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to update patient allergy.",
    };
  }
}

export async function removePatientAllergy(
  allergyId: string,
): Promise<{ success: true } | { error: string }> {
  try {
    if (!isValidUuid(allergyId)) return { error: "Invalid allergy ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_allergies");

    const existing = await db.patient_allergies.findFirst({
      where: { id: allergyId, clinic_id: tenant.clinicId },
    });
    if (!existing) return { error: "Allergy record not found." };

    await db.patient_allergies.update({
      where: { id: existing.id },
      data: { deleted_at: new Date() },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.allergy_removed",
      entityType: "patient",
      entityId: existing.patient_id,
      oldValues: { allergy_id: existing.id, allergen: existing.allergen },
    });

    revalidatePatientRoutes(existing.patient_id);
    return { success: true };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to remove patient allergy.",
    };
  }
}

export async function addPatientCondition(
  patientId: string,
  input: PatientConditionInput,
): Promise<
  { success: true; condition: PatientConditionRow } | { error: string }
> {
  try {
    if (!isValidUuid(patientId)) return { error: "Invalid patient ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_conditions");

    const parsed = patientConditionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid condition data.",
      };
    }

    const patient = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
      select: { id: true },
    });
    if (!patient) return { error: "Patient not found." };

    const row = await db.patient_conditions.create({
      data: {
        clinic_id: tenant.clinicId,
        patient_id: patient.id,
        code: parsed.data.code || null,
        code_system: parsed.data.code_system || "ICD-10",
        name: parsed.data.name,
        category: parsed.data.category,
        clinical_status: parsed.data.clinical_status,
        verification_status: parsed.data.verification_status,
        severity: parsed.data.severity || null,
        onset_date: parsed.data.onset_date
          ? new Date(parsed.data.onset_date)
          : null,
        resolved_date: parsed.data.resolved_date
          ? new Date(parsed.data.resolved_date)
          : null,
        notes: parsed.data.notes || null,
        recorded_by: tenant.profileId,
      },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.condition_added",
      entityType: "patient",
      entityId: patient.id,
      newValues: {
        condition_id: row.id,
        name: row.name,
        code: row.code,
        category: row.category,
      },
    });

    revalidatePatientRoutes(patient.id);
    return {
      success: true,
      condition: {
        id: row.id,
        clinic_id: row.clinic_id,
        patient_id: row.patient_id,
        code: row.code,
        code_system: row.code_system,
        name: row.name,
        category: row.category,
        clinical_status: row.clinical_status,
        verification_status: row.verification_status,
        severity: row.severity,
        onset_date: row.onset_date ? row.onset_date.toISOString() : null,
        resolved_date: row.resolved_date
          ? row.resolved_date.toISOString()
          : null,
        notes: row.notes,
        created_at: row.created_at.toISOString(),
      },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to add patient condition.",
    };
  }
}

export async function updatePatientCondition(
  conditionId: string,
  input: Partial<PatientConditionInput>,
): Promise<
  { success: true; condition: PatientConditionRow } | { error: string }
> {
  try {
    if (!isValidUuid(conditionId)) return { error: "Invalid condition ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_conditions");

    const parsed = patientConditionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid condition data.",
      };
    }

    const existing = await db.patient_conditions.findFirst({
      where: { id: conditionId, clinic_id: tenant.clinicId },
    });
    if (!existing) return { error: "Condition record not found." };

    const d = parsed.data;
    const row = await db.patient_conditions.update({
      where: { id: existing.id },
      data: {
        code: d.code || null,
        code_system: d.code_system || "ICD-10",
        name: d.name,
        category: d.category,
        clinical_status: d.clinical_status,
        verification_status: d.verification_status,
        severity: d.severity || null,
        onset_date: d.onset_date ? new Date(d.onset_date) : null,
        resolved_date: d.resolved_date ? new Date(d.resolved_date) : null,
        notes: d.notes || null,
      },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.condition_updated",
      entityType: "patient",
      entityId: existing.patient_id,
      oldValues: {
        condition_id: existing.id,
        clinical_status: existing.clinical_status,
      },
      newValues: {
        condition_id: row.id,
        clinical_status: row.clinical_status,
      },
    });

    revalidatePatientRoutes(existing.patient_id);
    return {
      success: true,
      condition: {
        id: row.id,
        clinic_id: row.clinic_id,
        patient_id: row.patient_id,
        code: row.code,
        code_system: row.code_system,
        name: row.name,
        category: row.category,
        clinical_status: row.clinical_status,
        verification_status: row.verification_status,
        severity: row.severity,
        onset_date: row.onset_date ? row.onset_date.toISOString() : null,
        resolved_date: row.resolved_date
          ? row.resolved_date.toISOString()
          : null,
        notes: row.notes,
        created_at: row.created_at.toISOString(),
      },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to update patient condition.",
    };
  }
}

export async function removePatientCondition(
  conditionId: string,
): Promise<{ success: true } | { error: string }> {
  try {
    if (!isValidUuid(conditionId)) return { error: "Invalid condition ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_conditions");

    const existing = await db.patient_conditions.findFirst({
      where: { id: conditionId, clinic_id: tenant.clinicId },
    });
    if (!existing) return { error: "Condition record not found." };

    await db.patient_conditions.update({
      where: { id: existing.id },
      data: { deleted_at: new Date() },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.condition_removed",
      entityType: "patient",
      entityId: existing.patient_id,
      oldValues: { condition_id: existing.id, name: existing.name },
    });

    revalidatePatientRoutes(existing.patient_id);
    return { success: true };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to remove patient condition.",
    };
  }
}

export async function addPatientGuardian(
  patientId: string,
  input: PatientGuardianInput,
): Promise<
  { success: true; guardian: PatientGuardianRow } | { error: string }
> {
  try {
    if (!isValidUuid(patientId)) return { error: "Invalid patient ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_guardians");

    const parsed = patientGuardianSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid guardian data.",
      };
    }

    const patient = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
      select: { id: true },
    });
    if (!patient) return { error: "Patient not found." };

    const row = await db.$transaction(async (tx) => {
      if (parsed.data.is_primary) {
        await tx.patient_guardians.updateMany({
          where: { clinic_id: tenant.clinicId, patient_id: patient.id },
          data: { is_primary: false },
        });
      }
      return tx.patient_guardians.create({
        data: {
          clinic_id: tenant.clinicId,
          patient_id: patient.id,
          full_name: parsed.data.full_name,
          relationship: parsed.data.relationship,
          phone: parsed.data.phone,
          alt_phone: parsed.data.alt_phone || null,
          email: parsed.data.email || null,
          national_id: parsed.data.national_id || null,
          is_primary: parsed.data.is_primary,
          is_emergency_contact: parsed.data.is_emergency_contact,
          is_legal_guardian: parsed.data.is_legal_guardian,
          address: parsed.data.address || null,
          notes: parsed.data.notes || null,
          recorded_by: tenant.profileId,
        },
      });
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.guardian_added",
      entityType: "patient",
      entityId: patient.id,
      newValues: {
        guardian_id: row.id,
        full_name: row.full_name,
        relationship: row.relationship,
      },
    });

    revalidatePatientRoutes(patient.id);
    return {
      success: true,
      guardian: {
        id: row.id,
        clinic_id: row.clinic_id,
        patient_id: row.patient_id,
        full_name: row.full_name,
        relationship: row.relationship,
        phone: row.phone,
        alt_phone: row.alt_phone,
        email: row.email,
        national_id: row.national_id,
        is_primary: row.is_primary,
        is_emergency_contact: row.is_emergency_contact,
        is_legal_guardian: row.is_legal_guardian,
        address: row.address,
        notes: row.notes,
        created_at: row.created_at.toISOString(),
      },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to add patient guardian.",
    };
  }
}

export async function updatePatientGuardian(
  guardianId: string,
  input: Partial<PatientGuardianInput>,
): Promise<
  { success: true; guardian: PatientGuardianRow } | { error: string }
> {
  try {
    if (!isValidUuid(guardianId)) return { error: "Invalid guardian ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_guardians");

    const parsed = patientGuardianSchema.partial().safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid guardian data.",
      };
    }

    const existing = await db.patient_guardians.findFirst({
      where: { id: guardianId, clinic_id: tenant.clinicId },
    });
    if (!existing) return { error: "Guardian record not found." };

    const d = parsed.data;
    const row = await db.$transaction(async (tx) => {
      if (d.is_primary) {
        await tx.patient_guardians.updateMany({
          where: {
            clinic_id: tenant.clinicId,
            patient_id: existing.patient_id,
            id: { not: existing.id },
          },
          data: { is_primary: false },
        });
      }
      return tx.patient_guardians.update({
        where: { id: existing.id },
        data: {
          ...(d.full_name !== undefined ? { full_name: d.full_name } : {}),
          ...(d.relationship !== undefined
            ? { relationship: d.relationship }
            : {}),
          ...(d.phone !== undefined ? { phone: d.phone } : {}),
          ...(d.alt_phone !== undefined
            ? { alt_phone: d.alt_phone || null }
            : {}),
          ...(d.email !== undefined ? { email: d.email || null } : {}),
          ...(d.national_id !== undefined
            ? { national_id: d.national_id || null }
            : {}),
          ...(d.is_primary !== undefined ? { is_primary: d.is_primary } : {}),
          ...(d.is_emergency_contact !== undefined
            ? { is_emergency_contact: d.is_emergency_contact }
            : {}),
          ...(d.is_legal_guardian !== undefined
            ? { is_legal_guardian: d.is_legal_guardian }
            : {}),
          ...(d.address !== undefined ? { address: d.address || null } : {}),
          ...(d.notes !== undefined ? { notes: d.notes || null } : {}),
        },
      });
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.guardian_updated",
      entityType: "patient",
      entityId: existing.patient_id,
      newValues: { guardian_id: row.id, full_name: row.full_name },
    });

    revalidatePatientRoutes(existing.patient_id);
    return {
      success: true,
      guardian: {
        id: row.id,
        clinic_id: row.clinic_id,
        patient_id: row.patient_id,
        full_name: row.full_name,
        relationship: row.relationship,
        phone: row.phone,
        alt_phone: row.alt_phone,
        email: row.email,
        national_id: row.national_id,
        is_primary: row.is_primary,
        is_emergency_contact: row.is_emergency_contact,
        is_legal_guardian: row.is_legal_guardian,
        address: row.address,
        notes: row.notes,
        created_at: row.created_at.toISOString(),
      },
    };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to update patient guardian.",
    };
  }
}

export async function removePatientGuardian(
  guardianId: string,
): Promise<{ success: true } | { error: string }> {
  try {
    if (!isValidUuid(guardianId)) return { error: "Invalid guardian ID." };
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    await requirePermission("patients.manage_guardians");

    const existing = await db.patient_guardians.findFirst({
      where: { id: guardianId, clinic_id: tenant.clinicId },
    });
    if (!existing) return { error: "Guardian record not found." };

    await db.patient_guardians.update({
      where: { id: existing.id },
      data: { deleted_at: new Date() },
    });

    await logClinicalAudit({
      schemaName: tenant.schemaName,
      clinicId: tenant.clinicId,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "patient.guardian_removed",
      entityType: "patient",
      entityId: existing.patient_id,
      oldValues: { guardian_id: existing.id, full_name: existing.full_name },
    });

    revalidatePatientRoutes(existing.patient_id);
    return { success: true };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "Failed to remove patient guardian.",
    };
  }
}

/** Overview data for the patient details modal (clinic-scoped, read-only). */
export async function getPatientOverview(
  patientId: string,
): Promise<PatientOverview> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  await requirePermission("patient.read");

  const permissions = await resolvePatientPermissions();

  const patient = await db.patients.findFirst({
    where: { id: patientId, clinic_id: tenant.clinicId },
    include: {
      profiles: {
        select: {
          id: true,
          auth_user_id: true,
          email: true,
          status: true,
        },
      },
    },
  });

  if (!patient) {
    throw new Error("Patient not found.");
  }

  const [
    appointments,
    encounters,
    appointmentsCount,
    encountersCount,
    lastSignInAt,
    allergiesRows,
    conditionsRows,
    guardiansRows,
    auditRows,
  ] = await Promise.all([
    db.appointments.findMany({
      where: { clinic_id: tenant.clinicId, patient_id: patientId },
      include: { profiles: { select: { full_name: true } } },
      orderBy: { appointment_date: "desc" },
      take: 10,
    }),
    db.encounters.findMany({
      where: { clinic_id: tenant.clinicId, patient_id: patientId },
      include: { profiles: { select: { full_name: true } } },
      orderBy: { encounter_date: "desc" },
      take: 10,
    }),
    db.appointments.count({
      where: { clinic_id: tenant.clinicId, patient_id: patientId },
    }),
    db.encounters.count({
      where: { clinic_id: tenant.clinicId, patient_id: patientId },
    }),
    (async (): Promise<string | null> => {
      const authUserId = patient.profiles?.auth_user_id;
      if (!authUserId) return null;
      try {
        const supabaseAdmin = createSupabaseServerClient();
        const { data } = await supabaseAdmin.auth.admin.getUserById(authUserId);
        return data.user?.last_sign_in_at ?? null;
      } catch {
        return null;
      }
    })(),
    db.patient_allergies?.findMany
      ? db.patient_allergies.findMany({
          where: { clinic_id: tenant.clinicId, patient_id: patientId },
          orderBy: { created_at: "desc" },
        })
      : Promise.resolve([]),
    db.patient_conditions?.findMany
      ? db.patient_conditions.findMany({
          where: { clinic_id: tenant.clinicId, patient_id: patientId },
          orderBy: { created_at: "desc" },
        })
      : Promise.resolve([]),
    db.patient_guardians?.findMany
      ? db.patient_guardians.findMany({
          where: { clinic_id: tenant.clinicId, patient_id: patientId },
          orderBy: [{ is_primary: "desc" }, { created_at: "desc" }],
        })
      : Promise.resolve([]),
    db.audit_logs?.findMany
      ? db.audit_logs.findMany({
          where: {
            tenant_id: tenant.clinicId,
            entity_type: "patient",
            entity_id: patientId,
          },
          orderBy: { created_at: "desc" },
          take: 25,
        })
      : Promise.resolve([]),
  ]);

  return {
    patient: mapPatientRow(patient, {
      canViewIdentifiers: permissions.canViewIdentifiers,
      canViewSensitive: permissions.canViewSensitive,
    }),
    portal: {
      hasAccount: Boolean(patient.profile_id),
      email: patient.profiles?.email ?? patient.email ?? null,
      status: patient.profiles?.status ?? null,
      lastSignInAt,
    },
    counts: {
      appointments: appointmentsCount,
      encounters: encountersCount,
    },
    recentAppointments: appointments.map((a) => ({
      id: a.id,
      appointment_date: a.appointment_date.toISOString(),
      status: String(a.status),
      notes: a.notes,
      doctorName: a.profiles?.full_name ?? null,
    })),
    recentEncounters: encounters.map((e) => ({
      id: e.id,
      encounter_date: e.encounter_date.toISOString(),
      encounter_type: e.encounter_type,
      diagnosis: e.diagnosis,
      notes: e.notes,
      doctorName: e.profiles?.full_name ?? null,
    })),
    allergies: allergiesRows.map((a) => ({
      id: a.id,
      clinic_id: a.clinic_id,
      patient_id: a.patient_id,
      allergen: a.allergen,
      allergy_type: a.allergy_type,
      severity: a.severity,
      reaction: a.reaction,
      clinical_status: a.clinical_status,
      onset_date: a.onset_date ? a.onset_date.toISOString() : null,
      notes: a.notes,
      created_at: a.created_at.toISOString(),
    })),
    conditions: conditionsRows.map((c) => ({
      id: c.id,
      clinic_id: c.clinic_id,
      patient_id: c.patient_id,
      code: c.code,
      code_system: c.code_system,
      name: c.name,
      category: c.category,
      clinical_status: c.clinical_status,
      verification_status: c.verification_status,
      severity: c.severity,
      onset_date: c.onset_date ? c.onset_date.toISOString() : null,
      resolved_date: c.resolved_date ? c.resolved_date.toISOString() : null,
      notes: c.notes,
      created_at: c.created_at.toISOString(),
    })),
    guardians: guardiansRows.map((g) => ({
      id: g.id,
      clinic_id: g.clinic_id,
      patient_id: g.patient_id,
      full_name: g.full_name,
      relationship: g.relationship,
      phone: g.phone,
      alt_phone: g.alt_phone,
      email: g.email,
      national_id: permissions.canViewIdentifiers
        ? g.national_id
        : maskNationalId(g.national_id),
      is_primary: g.is_primary,
      is_emergency_contact: g.is_emergency_contact,
      is_legal_guardian: g.is_legal_guardian,
      address: g.address,
      notes: g.notes,
      created_at: g.created_at.toISOString(),
    })),
    auditLogs: auditRows.map((log) => ({
      id: log.id,
      action: log.action,
      actor_email: log.actor_email,
      created_at: log.created_at.toISOString(),
      new_values: log.new_values,
    })),
    permissions,
  };
}

/**
 * Generate a new temporary portal password for an existing patient account.
 * Restricted server-side to clinic owners and doctors.
 */
export async function resetPatientPassword(
  patientId: string,
): Promise<{ success: true; tempPassword: string } | { error: string }> {
  try {
    const { tenant, db } = await requirePatientPasswordManager();

    const patient = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
      include: {
        profiles: {
          select: { id: true, auth_user_id: true },
        },
      },
    });

    if (!patient) {
      return { error: "Patient not found." };
    }
    if (!patient.profile_id || !patient.profiles?.auth_user_id) {
      return { error: "This patient does not have a portal account yet." };
    }

    const tempPassword = generateTempPassword();
    const supabaseAdmin = createSupabaseServerClient();
    const { error } = await supabaseAdmin.auth.admin.updateUserById(
      patient.profiles.auth_user_id,
      { password: tempPassword },
    );

    if (error) {
      return { error: error.message || "Failed to reset password." };
    }

    return { success: true, tempPassword };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}

/**
 * Set a custom portal password for an existing patient account.
 * Restricted server-side to clinic owners and doctors.
 */
export async function setPatientPassword(
  patientId: string,
  input: SetPatientPasswordInput,
): Promise<{ success: true } | { error: string }> {
  try {
    const { tenant, db } = await requirePatientPasswordManager();

    const parsed = setPatientPasswordSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message || "Invalid password.",
      };
    }

    const patient = await db.patients.findFirst({
      where: { id: patientId, clinic_id: tenant.clinicId },
      include: {
        profiles: {
          select: { id: true, auth_user_id: true },
        },
      },
    });

    if (!patient) {
      return { error: "Patient not found." };
    }
    if (!patient.profile_id || !patient.profiles?.auth_user_id) {
      return { error: "This patient does not have a portal account yet." };
    }

    const supabaseAdmin = createSupabaseServerClient();
    const { error } = await supabaseAdmin.auth.admin.updateUserById(
      patient.profiles.auth_user_id,
      { password: parsed.data.password },
    );

    if (error) {
      return { error: error.message || "Failed to update password." };
    }

    return { success: true };
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : "An unexpected error occurred",
    };
  }
}
