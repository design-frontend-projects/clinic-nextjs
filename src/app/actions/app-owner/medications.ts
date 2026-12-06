"use server";

import { Prisma } from "@prisma/client";
import { prismaCore } from "@/lib/db/core-prisma";
import { getTenantDb, type TenantDbClient } from "@/lib/db/tenant-context";
import { requireAppOwner } from "@/lib/app-owner-auth";
import { revalidatePath } from "next/cache";
import {
  medicationSchema,
  type MedicationFormData,
  type ClinicOption,
} from "@/types/medication.types";

const LIST_PATH = "/app-owner/medications";

async function resolveClinicSchemaName(
  clinicId: string,
): Promise<string | null> {
  const tenant = await prismaCore.tenants.findUnique({
    where: { id: clinicId },
    select: {
      schema_name: true,
      registration: { select: { schema_name: true } },
    },
  });
  return tenant?.registration?.schema_name ?? tenant?.schema_name ?? null;
}

async function findMedicationLocation(id: string): Promise<{
  db: TenantDbClient;
  medication: Awaited<ReturnType<TenantDbClient["medications"]["findUnique"]>>;
} | null> {
  const tenants = await prismaCore.tenants.findMany({
    where: { schema_name: { not: null } },
    select: {
      schema_name: true,
      registration: { select: { schema_name: true } },
    },
  });

  const seenSchemas = new Set<string>();
  for (const tenant of tenants) {
    const schemaName = tenant.registration?.schema_name ?? tenant.schema_name;
    if (!schemaName || seenSchemas.has(schemaName)) continue;
    seenSchemas.add(schemaName);
    const db = getTenantDb(schemaName);
    const medication = await db.medications.findUnique({ where: { id } });
    if (medication) {
      return { db, medication };
    }
  }

  const legacyDb = getTenantDb(null);
  const legacyMed = await legacyDb.medications.findUnique({ where: { id } });
  if (legacyMed) {
    return { db: legacyDb, medication: legacyMed };
  }

  return null;
}

/**
 * Clinics the owner can manage medications for (dropdown source).
 */
export async function getManagedClinics(): Promise<ClinicOption[]> {
  await requireAppOwner();

  const tenants = await prismaCore.tenants.findMany({
    where: { status: "active" },
    select: {
      id: true,
      tenant_name: true,
      registration: { select: { clinic_name: true } },
    },
    orderBy: { tenant_name: "asc" },
  });

  return tenants.map((t) => ({
    id: t.id,
    name: t.registration?.clinic_name || t.tenant_name,
  }));
}

/**
 * All medications for a single clinic (active first, then alphabetical).
 */
export async function getMedications(clinicId: string) {
  await requireAppOwner();

  const schemaName = await resolveClinicSchemaName(clinicId);
  const db = getTenantDb(schemaName);
  const medications = await db.medications.findMany({
    where: { clinic_id: clinicId },
    orderBy: [{ is_active: "desc" }, { generic_name: "asc" }],
  });

  return medications.map((medication) => ({
    ...medication,
    price: medication.price ? Number(medication.price) : null,
  }));
}

/**
 * Single medication by id.
 */
export async function getMedication(id: string) {
  await requireAppOwner();

  const located = await findMedicationLocation(id);
  if (!located?.medication) return null;

  return {
    ...located.medication,
    price: located.medication.price ? Number(located.medication.price) : null,
  };
}

/**
 * Create or update a medication for a clinic.
 * `medications.id` has no DB default, so a UUID is generated on create.
 */
export async function upsertMedication(data: MedicationFormData) {
  await requireAppOwner();

  const parsed = medicationSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || "Invalid medication data" };
  }

  const { id, price, ...rest } = parsed.data;
  const writeData = {
    ...rest,
    price: price ?? null,
  };

  const schemaName = await resolveClinicSchemaName(rest.clinic_id);
  const db = getTenantDb(schemaName);

  try {
    if (id) {
      const updated = await db.medications.update({
        where: { id },
        data: writeData,
      });
      revalidatePath(LIST_PATH);
      return {
        success: true,
        medication: {
          ...updated,
          price: updated.price ? Number(updated.price) : null,
        },
      };
    }

    const created = await db.medications.create({
      data: { id: crypto.randomUUID(), ...writeData },
    });
    revalidatePath(LIST_PATH);
    return {
      success: true,
      medication: {
        ...created,
        price: created.price ? Number(created.price) : null,
      },
    };
  } catch (error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return {
        error:
          "A medication with this name and strength already exists for this clinic.",
      };
    }
    throw error;
  }
}

/**
 * Soft enable/disable a medication (keeps prescription/stock references intact).
 */
export async function toggleMedicationActive(id: string, isActive: boolean) {
  await requireAppOwner();

  const located = await findMedicationLocation(id);
  if (!located) {
    return { error: "Medication not found." };
  }

  await located.db.medications.update({
    where: { id },
    data: {
      is_active: isActive,
      stopped_at: isActive ? null : new Date(),
      ...(isActive ? { stopped_by: null, stop_reason: null } : {}),
    },
  });

  revalidatePath(LIST_PATH);
  return { success: true };
}
