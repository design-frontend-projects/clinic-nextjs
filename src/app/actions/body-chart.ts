"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prismaCore } from "@/lib/db/core-prisma";
import { getTenantDb } from "@/lib/db/tenant-context";
import { requireTenantInfo } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { requireCurrentPatient } from "@/lib/patient-auth";
import { logClinicalAudit } from "@/lib/clinical-audit";
import { DOCTOR_PAGE_ROLES } from "@/types/clinic.types";
import {
  bodyChartDataSchema,
  savePatientBodyChartSchema,
  type BodyChartData,
  type DiagramKey,
  type PatientBodyChartContext,
  type PatientBodyChartRecord,
  type SavePatientBodyChartInput,
  type SpecialtyOption,
} from "@/types/body-chart.types";
import {
  createEmptyBodyChartData,
  getDiagramDefinition,
  isDiagramKey,
  resolveDiagramKeyForSpecialty,
} from "@/lib/body-chart/registry";
import {
  buildTenantDiagramScope,
  validateDiagramSelectionForTenant,
  type RawSpecialtyRecord,
  type TenantDiagramScope,
} from "@/lib/body-chart/tenant-diagram-policy";
import { renderAnimatedSvg } from "@/lib/body-chart/svg-serializer";

function isPractitioner(role: string): boolean {
  return (DOCTOR_PAGE_ROLES as readonly string[]).includes(role);
}

function normalizeChartData(
  raw: unknown,
  diagramKey: DiagramKey,
): BodyChartData {
  const parsed = bodyChartDataSchema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  return createEmptyBodyChartData(diagramKey);
}

type SpecialtyLabel = { name: string; name_ar: string | null };

function serializeSnapshotRow(
  row: {
    id: string;
    clinic_id: string;
    patient_id: string;
    specialty_id: string | null;
    diagram_key: string;
    encounter_id: string | null;
    appointment_id: string | null;
    doctor_id: string | null;
    version: number;
    title: string | null;
    overall_notes: string | null;
    chart_data: unknown;
    animated_svg: string;
    share_with_patient: boolean;
    created_at: Date;
    updated_at: Date;
    profiles?: { full_name: string | null } | null;
    specialties?: SpecialtyLabel | null;
  },
  specialtyById?: Map<string, SpecialtyLabel>,
): PatientBodyChartRecord {
  const key: DiagramKey = isDiagramKey(row.diagram_key)
    ? row.diagram_key
    : "general_body";
  const resolvedSpecialty =
    row.specialties ??
    (row.specialty_id ? specialtyById?.get(row.specialty_id) ?? null : null);
  return {
    id: row.id,
    clinic_id: row.clinic_id,
    patient_id: row.patient_id,
    specialty_id: row.specialty_id,
    diagram_key: key,
    encounter_id: row.encounter_id,
    appointment_id: row.appointment_id,
    doctor_id: row.doctor_id,
    doctor_name: row.profiles?.full_name ?? null,
    specialty_name: resolvedSpecialty?.name ?? null,
    specialty_name_ar: resolvedSpecialty?.name_ar ?? null,
    version: row.version,
    title: row.title,
    overall_notes: row.overall_notes,
    chart_data: normalizeChartData(row.chart_data, key),
    animated_svg: row.animated_svg,
    share_with_patient: row.share_with_patient,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function toSpecialtyOption(s: {
  id: string;
  name: string;
  name_ar: string | null;
  diagram_key?: string | null;
}): SpecialtyOption {
  return {
    id: s.id,
    name: s.name,
    name_ar: s.name_ar,
    diagram_key: resolveDiagramKeyForSpecialty(s),
  };
}

async function resolveRegistrationSpecialtyId(tenant: {
  clinicId: string;
  coreTenantId?: string | null;
  registrationSpecialtyId?: string | null;
}): Promise<string | null> {
  if (tenant.registrationSpecialtyId !== undefined) {
    return tenant.registrationSpecialtyId;
  }
  const coreTenantId = tenant.coreTenantId ?? tenant.clinicId;
  if (!coreTenantId || !prismaCore.tenant_registrations?.findUnique) {
    return null;
  }
  const registration = await prismaCore.tenant_registrations.findUnique({
    where: { tenant_id: coreTenantId },
    select: { specialty_id: true },
  });
  return registration?.specialty_id ?? null;
}

async function resolveTenantDiagramScope(
  tenant: {
    clinicId: string;
    coreTenantId?: string | null;
    registrationSpecialtyId?: string | null;
  },
  db: ReturnType<typeof getTenantDb>,
  preloadedClinicSpecialtyId?: string | null,
  preloadedSpecialtyMap?: Map<string, RawSpecialtyRecord>,
): Promise<TenantDiagramScope> {
  const [registrationSpecialtyId, clinicSpecialtyId] = await Promise.all([
    resolveRegistrationSpecialtyId(tenant),
    preloadedClinicSpecialtyId !== undefined
      ? Promise.resolve(preloadedClinicSpecialtyId)
      : db.clinics
          .findUnique({
            where: { id: tenant.clinicId },
            select: { specialty_id: true },
          })
          .then((row) => row?.specialty_id ?? null),
  ]);

  const candidateIds = Array.from(
    new Set(
      [registrationSpecialtyId, clinicSpecialtyId].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  );

  const specialtyMap = new Map<string, RawSpecialtyRecord>(
    preloadedSpecialtyMap ?? [],
  );
  const missingIds = candidateIds.filter((id) => !specialtyMap.has(id));

  if (missingIds.length > 0 && prismaCore.specialties?.findMany) {
    const rows =
      (await prismaCore.specialties.findMany({
        where: { id: { in: missingIds } },
        select: { id: true, name: true, name_ar: true, diagram_key: true },
      })) ?? [];
    for (const row of rows) {
      specialtyMap.set(row.id, row);
    }
  }

  const registrationSpecialty = registrationSpecialtyId
    ? (specialtyMap.get(registrationSpecialtyId) ?? null)
    : null;
  const clinicSpecialty = clinicSpecialtyId
    ? (specialtyMap.get(clinicSpecialtyId) ?? null)
    : null;

  return buildTenantDiagramScope({
    registrationSpecialty,
    clinicSpecialty,
  });
}

async function fetchCoreSpecialtyLabels(
  ids: Array<string | null | undefined>,
): Promise<Map<string, SpecialtyLabel>> {
  const uniqueIds = Array.from(
    new Set(ids.filter((id): id is string => Boolean(id))),
  );
  if (uniqueIds.length === 0) return new Map();
  const rows =
    (await prismaCore.specialties.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, name: true, name_ar: true },
    })) ?? [];
  return new Map(rows.map((r) => [r.id, { name: r.name, name_ar: r.name_ar }]));
}

export async function getPatientBodyCharts(
  patientId: string,
  requestedDiagramKey?: string,
): Promise<PatientBodyChartContext> {
  const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
  const practitioner = isPractitioner(tenant.role);
  if (!practitioner) {
    const canRead = await hasPermission("patient.read");
    if (!canRead) {
      throw new Error("Unauthorized");
    }
  }

  const patient = await db.patients.findFirst({
    where: { id: patientId, clinic_id: tenant.clinicId },
    select: { id: true, first_name: true, last_name: true },
  });
  if (!patient) {
    throw new Error("Patient not found");
  }

  const [clinic, doctorLinks, allSpecialtiesRows, snapshotRows, registrationSpecialtyId] =
    await Promise.all([
      db.clinics.findUnique({
        where: { id: tenant.clinicId },
        select: { specialty_id: true },
      }),
      practitioner
        ? db.doctor_specialties.findMany({
            where: { profile_id: tenant.profileId },
            select: { specialty_id: true },
          })
        : Promise.resolve([]),
      prismaCore.specialties.findMany({
        where: { is_active: true },
        select: { id: true, name: true, name_ar: true, diagram_key: true },
        orderBy: [{ display_order: "asc" }, { name: "asc" }],
      }),
      db.patient_body_charts.findMany({
        where: { clinic_id: tenant.clinicId, patient_id: patientId },
        include: {
          profiles: { select: { full_name: true } },
        },
        orderBy: [{ created_at: "desc" }, { version: "desc" }],
        take: 100,
      }),
      resolveRegistrationSpecialtyId(tenant),
    ]);

  const allSpecialtyMap = new Map<string, RawSpecialtyRecord>(
    allSpecialtiesRows.map((s) => [s.id, s]),
  );
  const missingSpecialtyIds = [
    registrationSpecialtyId,
    clinic?.specialty_id,
    ...doctorLinks.map((d) => d.specialty_id),
    ...snapshotRows.map((r) => r.specialty_id),
  ]
    .filter((id): id is string => Boolean(id))
    .filter((id) => !allSpecialtyMap.has(id));

  if (missingSpecialtyIds.length > 0) {
    const extra = await prismaCore.specialties.findMany({
      where: { id: { in: Array.from(new Set(missingSpecialtyIds)) } },
      select: { id: true, name: true, name_ar: true, diagram_key: true },
    });
    for (const s of extra) {
      allSpecialtyMap.set(s.id, s);
    }
  }

  const scope = await resolveTenantDiagramScope(
    { ...tenant, registrationSpecialtyId },
    db,
    clinic?.specialty_id ?? null,
    allSpecialtyMap,
  );
  const clinicSpecialty = scope.specialty;
  const allowedDiagramKeys = [...scope.allowedDiagramKeys];

  const doctorSpecialties = doctorLinks
    .map((l) => allSpecialtyMap.get(l.specialty_id))
    .filter((s): s is NonNullable<typeof s> => Boolean(s))
    .map(toSpecialtyOption);

  const allSpecialties = allSpecialtiesRows.map(toSpecialtyOption);
  const labelMap = new Map<string, SpecialtyLabel>(
    Array.from(allSpecialtyMap.entries()).map(([id, s]) => [
      id,
      { name: s.name, name_ar: s.name_ar },
    ]),
  );

  const snapshots = snapshotRows.map((row) =>
    serializeSnapshotRow(row, labelMap),
  );

  const latestByDiagram: Partial<Record<DiagramKey, PatientBodyChartRecord>> =
    {};
  for (const snap of snapshots) {
    if (!latestByDiagram[snap.diagram_key]) {
      latestByDiagram[snap.diagram_key] = snap;
    }
  }

  const defaultDiagramKey: DiagramKey =
    requestedDiagramKey &&
    isDiagramKey(requestedDiagramKey) &&
    allowedDiagramKeys.includes(requestedDiagramKey)
      ? requestedDiagramKey
      : scope.allowedDiagramKey;

  return {
    patientId: patient.id,
    patientName:
      `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() ||
      "Patient",
    clinicSpecialty,
    doctorSpecialties,
    allSpecialties,
    allowedDiagramKeys,
    defaultDiagramKey,
    snapshots,
    latestByDiagram,
    canEdit: practitioner,
  };
}

export async function savePatientBodyChart(
  input: SavePatientBodyChartInput,
): Promise<{ success: true; chart: PatientBodyChartRecord } | { error: string }> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    if (!isPractitioner(tenant.role)) {
      return { error: "Unauthorized: only practitioners can save body charts" };
    }

    const parsed = savePatientBodyChartSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: parsed.error.issues[0]?.message ?? "Invalid body chart data",
      };
    }
    const data = parsed.data;

    const patient = await db.patients.findFirst({
      where: { id: data.patientId, clinic_id: tenant.clinicId },
      select: { id: true, first_name: true, last_name: true },
    });
    if (!patient) {
      return { error: "Patient not found" };
    }

    const scope = await resolveTenantDiagramScope(tenant, db);
    const scopeValidation = validateDiagramSelectionForTenant(
      {
        diagramKey: data.diagramKey,
        chartDataDiagramKey: data.chartData.diagramKey,
        specialtyId: data.specialtyId,
      },
      scope,
    );
    if (!scopeValidation.valid) {
      return { error: scopeValidation.error };
    }

    const diagram = getDiagramDefinition(data.diagramKey);
    const validPartIds = new Set(diagram.parts.map((p) => p.id));
    for (const partId of Object.keys(data.chartData.parts)) {
      if (!validPartIds.has(partId)) {
        return {
          error: `Invalid anatomical part "${partId}" for diagram "${data.diagramKey}"`,
        };
      }
    }

    const appointment = await db.appointments.findFirst({
      where: {
        id: data.appointmentId,
        clinic_id: tenant.clinicId,
        patient_id: data.patientId,
        doctor_id: tenant.profileId,
      },
      select: { id: true, status: true, branch_id: true },
    });
    if (!appointment) {
      return { error: "Active appointment not found" };
    }
    if (appointment.status === "cancelled" || appointment.status === "no_show") {
      return { error: "Cannot save a body chart for a cancelled appointment" };
    }
    if (appointment.status === "completed") {
      if (!data.encounterId) {
        return { error: "Cannot edit body chart for a completed appointment" };
      }
      const linkedEncounter = await db.encounters.findFirst({
        where: {
          id: data.encounterId,
          clinic_id: tenant.clinicId,
          patient_id: data.patientId,
          doctor_id: tenant.profileId,
          appointment_id: appointment.id,
        },
        select: { id: true },
      });
      if (!linkedEncounter) {
        return { error: "Cannot attach body chart: linked encounter not found" };
      }
      const alreadyAttached = await db.patient_body_charts.findFirst({
        where: {
          clinic_id: tenant.clinicId,
          encounter_id: linkedEncounter.id,
        },
        select: { id: true },
      });
      if (alreadyAttached) {
        return { error: "A body chart is already attached to this encounter" };
      }
    }

    const patientName =
      `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() ||
      "Patient";

    const created = await db.$transaction(async (tx) => {
      const latest = await tx.patient_body_charts.findFirst({
        where: {
          clinic_id: tenant.clinicId,
          patient_id: data.patientId,
          diagram_key: data.diagramKey,
        },
        orderBy: { version: "desc" },
        select: { version: true },
      });

      const nextVersion = (latest?.version ?? 0) + 1;

      const normalizedChartData: BodyChartData = {
        ...data.chartData,
        diagramKey: data.diagramKey,
      };

      const animatedSvg = renderAnimatedSvg({
        diagram,
        chartData: normalizedChartData,
        locale: data.locale,
        meta: {
          patientName,
          doctorName: tenant.fullName,
          clinicName: tenant.clinicName,
          recordedAt: new Date().toISOString(),
          version: nextVersion,
        },
      });

      const row = await tx.patient_body_charts.create({
        data: {
          clinic_id: tenant.clinicId,
          branch_id: appointment.branch_id ?? tenant.branchId ?? null,
          patient_id: data.patientId,
          specialty_id: scope.specialty?.id ?? null,
          diagram_key: data.diagramKey,
          encounter_id: data.encounterId ?? null,
          appointment_id: appointment.id,
          doctor_id: tenant.profileId,
          version: nextVersion,
          title: data.title || null,
          overall_notes: data.overallNotes || null,
          chart_data: normalizedChartData,
          animated_svg: animatedSvg,
          share_with_patient: data.shareWithPatient,
        },
        include: {
          profiles: { select: { full_name: true } },
        },
      });

      return row;
    });

    const labelMap = await fetchCoreSpecialtyLabels([created.specialty_id]);

    await logClinicalAudit({
      clinicId: tenant.clinicId,
      schemaName: tenant.schemaName,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "BODY_CHART_SAVED",
      entityType: "patient_body_charts",
      entityId: created.id,
      newValues: {
        patient_id: data.patientId,
        diagram_key: data.diagramKey,
        version: created.version,
        marked_parts_count: Object.keys(data.chartData.parts).length,
      },
    });

    revalidatePath(`/doctor/patients/${data.patientId}`);
    revalidatePath("/admin/patients");
    revalidatePath("/patient/reports");

    return { success: true, chart: serializeSnapshotRow(created, labelMap) };
  } catch (error) {
    console.error("[body-chart] savePatientBodyChart failed:", error);
    return { error: "Failed to save body chart snapshot" };
  }
}

const attachAppointmentChartSchema = z.object({
  appointmentId: z.string().uuid(),
  encounterId: z.string().uuid(),
});

/**
 * Link the latest body chart snapshot already saved during an appointment
 * (`encounter_id IS NULL`) to the newly recorded encounter without creating
 * a duplicate snapshot row.
 */
export async function attachAppointmentBodyChartToEncounter(input: {
  appointmentId: string;
  encounterId: string;
}): Promise<
  | { success: true; chartId: string | null; alreadyAttached?: boolean }
  | { error: string }
> {
  try {
    const tenant = await requireTenantInfo();
    const db = getTenantDb(tenant.schemaName);
    if (!isPractitioner(tenant.role)) {
      return { error: "Unauthorized" };
    }

    const parsed = attachAppointmentChartSchema.safeParse(input);
    if (!parsed.success) {
      return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
    }
    const { appointmentId, encounterId } = parsed.data;

    const encounter = await db.encounters.findFirst({
      where: {
        id: encounterId,
        clinic_id: tenant.clinicId,
        doctor_id: tenant.profileId,
        appointment_id: appointmentId,
      },
      select: { id: true, patient_id: true },
    });
    if (!encounter) {
      return { error: "Encounter not found for this appointment" };
    }

    const alreadyAttached = await db.patient_body_charts.findFirst({
      where: {
        clinic_id: tenant.clinicId,
        encounter_id: encounter.id,
      },
      select: { id: true },
    });
    if (alreadyAttached) {
      return {
        success: true,
        chartId: alreadyAttached.id,
        alreadyAttached: true,
      };
    }

    const unattached = await db.patient_body_charts.findFirst({
      where: {
        clinic_id: tenant.clinicId,
        appointment_id: appointmentId,
        encounter_id: null,
      },
      orderBy: [{ created_at: "desc" }, { version: "desc" }],
      select: { id: true },
    });

    if (!unattached) {
      return { success: true, chartId: null };
    }

    const updated = await db.patient_body_charts.update({
      where: { id: unattached.id },
      data: { encounter_id: encounter.id },
      select: { id: true },
    });

    revalidatePath(`/doctor/patients/${encounter.patient_id}`);
    return { success: true, chartId: updated.id };
  } catch (error) {
    console.error(
      "[body-chart] attachAppointmentBodyChartToEncounter failed:",
      error,
    );
    return { error: "Failed to attach body chart to encounter" };
  }
}

export async function toggleBodyChartSharing(
  chartId: string,
  shareWithPatient: boolean,
): Promise<{ success: true; share_with_patient: boolean } | { error: string }> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    if (!isPractitioner(tenant.role)) {
      return { error: "Unauthorized" };
    }

    const existing = await db.patient_body_charts.findFirst({
      where: { id: chartId, clinic_id: tenant.clinicId },
      select: { id: true, patient_id: true },
    });
    if (!existing) {
      return { error: "Body chart snapshot not found" };
    }

    await db.patient_body_charts.update({
      where: { id: existing.id },
      data: { share_with_patient: shareWithPatient },
    });

    revalidatePath(`/doctor/patients/${existing.patient_id}`);
    revalidatePath("/patient/reports");

    return { success: true, share_with_patient: shareWithPatient };
  } catch (error) {
    console.error("[body-chart] toggleBodyChartSharing failed:", error);
    return { error: "Failed to update sharing setting" };
  }
}

export async function deletePatientBodyChart(
  chartId: string,
): Promise<{ success: true } | { error: string }> {
  try {
    const tenant = await requireTenantInfo();
  const db = getTenantDb(tenant.schemaName);
    if (!isPractitioner(tenant.role)) {
      return { error: "Unauthorized" };
    }

    const existing = await db.patient_body_charts.findFirst({
      where: { id: chartId, clinic_id: tenant.clinicId },
      select: { id: true, patient_id: true, diagram_key: true, version: true },
    });
    if (!existing) {
      return { error: "Body chart snapshot not found" };
    }

    await db.patient_body_charts.update({
      where: { id: existing.id },
      data: { deleted_at: new Date() },
    });

    await logClinicalAudit({
      clinicId: tenant.clinicId,
      schemaName: tenant.schemaName,
      actorId: tenant.profileId,
      actorEmail: tenant.email,
      action: "BODY_CHART_DELETED",
      entityType: "patient_body_charts",
      entityId: existing.id,
      oldValues: {
        patient_id: existing.patient_id,
        diagram_key: existing.diagram_key,
        version: existing.version,
      },
    });

    revalidatePath(`/doctor/patients/${existing.patient_id}`);
    revalidatePath("/patient/reports");
    return { success: true };
  } catch (error) {
    console.error("[body-chart] deletePatientBodyChart failed:", error);
    return { error: "Failed to delete body chart snapshot" };
  }
}

export async function getMyBodyCharts(): Promise<{
  patientName: string;
  charts: PatientBodyChartRecord[];
}> {
  const { tenant, patient } = await requireCurrentPatient();
  const db = getTenantDb(tenant.schemaName);

  const rows = await db.patient_body_charts.findMany({
    where: {
      clinic_id: tenant.clinicId,
      patient_id: patient.id,
      share_with_patient: true,
    },
    include: {
      profiles: { select: { full_name: true } },
    },
    orderBy: [{ created_at: "desc" }, { version: "desc" }],
    take: 50,
  });

  const labelMap = await fetchCoreSpecialtyLabels(rows.map((r) => r.specialty_id));

  return {
    patientName:
      `${patient.first_name ?? ""} ${patient.last_name ?? ""}`.trim() ||
      "Patient",
    charts: rows.map((r) => serializeSnapshotRow(r, labelMap)),
  };
}
