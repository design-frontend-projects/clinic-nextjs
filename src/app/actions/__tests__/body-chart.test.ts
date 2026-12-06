import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockRequireTenantInfo,
  mockHasPermission,
  mockRequireCurrentPatient,
  mockRevalidatePath,
  mockLogClinicalAudit,
  mockTx,
  mockPrisma,
} = vi.hoisted(() => {
  const tx = {
    patient_body_charts: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    audit_logs: {
      create: vi.fn(),
    },
  };
  return {
    mockRequireTenantInfo: vi.fn(),
    mockHasPermission: vi.fn(),
    mockRequireCurrentPatient: vi.fn(),
    mockRevalidatePath: vi.fn(),
    mockLogClinicalAudit: vi.fn(),
    mockTx: tx,
    mockPrisma: {
      patients: { findFirst: vi.fn() },
      appointments: { findFirst: vi.fn() },
      encounters: { findFirst: vi.fn() },
      clinics: { findUnique: vi.fn() },
      doctor_specialties: { findMany: vi.fn() },
      specialties: { findMany: vi.fn() },
      tenant_registrations: { findUnique: vi.fn() },
      patient_body_charts: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
      },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    specialties: mockPrisma.specialties,
    tenant_registrations: mockPrisma.tenant_registrations,
  },
}));
vi.mock("@/lib/auth", () => ({ requireTenantInfo: mockRequireTenantInfo }));
vi.mock("@/lib/permissions", () => ({ hasPermission: mockHasPermission }));
vi.mock("@/lib/patient-auth", () => ({
  requireCurrentPatient: mockRequireCurrentPatient,
}));
vi.mock("@/lib/clinical-audit", () => ({
  logClinicalAudit: mockLogClinicalAudit,
}));
vi.mock("next/cache", () => ({ revalidatePath: mockRevalidatePath }));

import {
  attachAppointmentBodyChartToEncounter,
  deletePatientBodyChart,
  getMyBodyCharts,
  getPatientBodyCharts,
  savePatientBodyChart,
} from "../body-chart";
import { createEmptyBodyChartData } from "@/lib/body-chart/registry";

const CLINIC_ID = "11111111-1111-4111-8111-111111111111";
const PATIENT_ID = "22222222-2222-4222-8222-222222222222";
const DOCTOR_ID = "33333333-3333-4333-8333-333333333333";
const SPEC_ID = "44444444-4444-4444-8444-444444444444";
const CARDIO_SPEC_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const APPT_ID = "66666666-6666-4666-8666-666666666666";
const ENCOUNTER_ID = "77777777-7777-4777-8777-777777777777";

const DENTISTRY_SPECIALTY = {
  id: SPEC_ID,
  name: "Dentistry",
  name_ar: "الأسنان",
  diagram_key: "dentistry",
};

const CARDIOLOGY_SPECIALTY = {
  id: CARDIO_SPEC_ID,
  name: "Cardiology",
  name_ar: "القلب",
  diagram_key: "cardiology",
};

describe("body-chart server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireTenantInfo.mockResolvedValue({
      clinicId: CLINIC_ID,
      branchId: null,
      profileId: DOCTOR_ID,
      role: "doctor",
      fullName: "Dr. Dentist",
      email: "dentist@clinic.com",
      clinicName: "Smile Clinic",
      clinicSpecialtyId: SPEC_ID,
      registrationSpecialtyId: SPEC_ID,
    });
    mockPrisma.clinics.findUnique.mockResolvedValue({ specialty_id: SPEC_ID });
    mockPrisma.specialties.findMany.mockResolvedValue([DENTISTRY_SPECIALTY]);
    mockPrisma.tenant_registrations.findUnique.mockResolvedValue({
      specialty_id: SPEC_ID,
    });
  });

  it("blocks cross-tenant access when patient is not in caller clinic", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue(null);
    await expect(getPatientBodyCharts(PATIENT_ID)).rejects.toThrow(
      "Patient not found",
    );
  });

  it("rejects non-practitioners trying to save a body chart", async () => {
    mockRequireTenantInfo.mockResolvedValue({
      clinicId: CLINIC_ID,
      profileId: DOCTOR_ID,
      role: "receptionist",
    });

    const chartData = createEmptyBodyChartData("dentistry");
    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData,
    });
    expect("error" in res).toBe(true);
  });

  it("rejects saving a body chart without an appointmentId", async () => {
    const chartData = createEmptyBodyChartData("dentistry");
    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData,
    } as unknown as Parameters<typeof savePatientBodyChart>[0]);
    expect("error" in res).toBe(true);
  });

  it("rejects unknown anatomical part IDs for the selected diagram", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });

    const chartData = createEmptyBodyChartData("dentistry");
    chartData.parts.non_existent_organ = {
      partId: "non_existent_organ",
      conditionKey: "caries",
      severity: "moderate",
      findings: "Invalid",
      treatmentPlan: "",
      updatedAt: new Date().toISOString(),
    };

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData,
    });
    expect("error" in res).toBe(true);
  });

  it("rejects standalone body chart saves for a completed appointment", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockPrisma.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "completed",
      branch_id: null,
    });

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("dentistry"),
    });
    expect(res).toEqual({
      error: "Cannot edit body chart for a completed appointment",
    });
  });

  it("allows attaching a body chart to a newly saved encounter on a completed appointment once", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockPrisma.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "completed",
      branch_id: null,
    });
    mockPrisma.encounters.findFirst.mockResolvedValue({ id: ENCOUNTER_ID });
    mockPrisma.patient_body_charts.findFirst.mockResolvedValue(null);
    mockTx.patient_body_charts.findFirst.mockResolvedValue({ version: 1 });
    mockTx.patient_body_charts.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: "55555555-5555-4555-8555-555555555555",
        ...data,
        created_at: new Date("2026-11-27T12:00:00Z"),
        updated_at: new Date("2026-11-27T12:00:00Z"),
        profiles: { full_name: "Dr. Dentist" },
        specialties: { name: "Dentistry", name_ar: "الأسنان" },
      }),
    );

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      encounterId: ENCOUNTER_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("dentistry"),
    });
    expect("success" in res && res.success).toBe(true);
  });

  it("rejects attaching another body chart when an encounter already has one", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockPrisma.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "completed",
      branch_id: null,
    });
    mockPrisma.encounters.findFirst.mockResolvedValue({ id: ENCOUNTER_ID });
    mockPrisma.patient_body_charts.findFirst.mockResolvedValue({
      id: "88888888-8888-4888-8888-888888888888",
    });

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      encounterId: ENCOUNTER_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("dentistry"),
    });
    expect(res).toEqual({
      error: "A body chart is already attached to this encounter",
    });
  });

  it("increments version sequentially and persists server-rendered animated SVG", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockPrisma.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "scheduled",
      branch_id: null,
    });
    mockTx.patient_body_charts.findFirst.mockResolvedValue({ version: 1 });
    mockTx.patient_body_charts.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: "55555555-5555-4555-8555-555555555555",
        ...data,
        created_at: new Date("2026-11-27T12:00:00Z"),
        updated_at: new Date("2026-11-27T12:00:00Z"),
        profiles: { full_name: "Dr. Dentist" },
        specialties: { name: "Dentistry", name_ar: "الأسنان" },
      }),
    );

    const chartData = createEmptyBodyChartData("dentistry");
    chartData.parts.tooth_11 = {
      partId: "tooth_11",
      conditionKey: "caries",
      severity: "moderate",
      findings: "Mesial caries lesion",
      treatmentPlan: "Composite filling",
      surfaces: ["M"],
      updatedAt: new Date().toISOString(),
    };

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "dentistry",
      specialtyId: SPEC_ID,
      shareWithPatient: true,
      locale: "en",
      chartData,
    });

    expect("success" in res && res.success).toBe(true);
    if ("success" in res) {
      expect(res.chart.version).toBe(2);
      expect(res.chart.animated_svg).toContain("<svg");
      expect(res.chart.animated_svg).toContain("@keyframes");
    }
    expect(mockTx.audit_logs.create).not.toHaveBeenCalled();
    expect(mockLogClinicalAudit).toHaveBeenCalledTimes(1);
    expect(mockLogClinicalAudit).toHaveBeenCalledWith({
      clinicId: CLINIC_ID,
      actorId: DOCTOR_ID,
      actorEmail: "dentist@clinic.com",
      action: "BODY_CHART_SAVED",
      entityType: "patient_body_charts",
      entityId: "55555555-5555-4555-8555-555555555555",
      newValues: {
        patient_id: PATIENT_ID,
        diagram_key: "dentistry",
        version: 2,
        marked_parts_count: 1,
      },
    });
  });

  it("soft-deletes a body chart snapshot and records a clinical audit log", async () => {
    const CHART_ID = "99999999-9999-4999-8999-999999999999";
    mockPrisma.patient_body_charts.findFirst.mockResolvedValue({
      id: CHART_ID,
      patient_id: PATIENT_ID,
      diagram_key: "dentistry",
      version: 3,
    });
    mockPrisma.patient_body_charts.update.mockResolvedValue({ id: CHART_ID });

    const res = await deletePatientBodyChart(CHART_ID);
    expect(res).toEqual({ success: true });
    expect(mockPrisma.patient_body_charts.update).toHaveBeenCalledWith({
      where: { id: CHART_ID },
      data: { deleted_at: expect.any(Date) },
    });
    expect(mockTx.audit_logs.create).not.toHaveBeenCalled();
    expect(mockLogClinicalAudit).toHaveBeenCalledTimes(1);
    expect(mockLogClinicalAudit).toHaveBeenCalledWith({
      clinicId: CLINIC_ID,
      actorId: DOCTOR_ID,
      actorEmail: "dentist@clinic.com",
      action: "BODY_CHART_DELETED",
      entityType: "patient_body_charts",
      entityId: CHART_ID,
      oldValues: {
        patient_id: PATIENT_ID,
        diagram_key: "dentistry",
        version: 3,
      },
    });
  });

  it("getMyBodyCharts filters strictly to share_with_patient = true for the current patient", async () => {
    mockRequireCurrentPatient.mockResolvedValue({
      tenant: { clinicId: CLINIC_ID },
      patient: { id: PATIENT_ID, first_name: "Sara", last_name: "Noor" },
    });
    mockPrisma.patient_body_charts.findMany.mockResolvedValue([]);

    const res = await getMyBodyCharts();
    expect(res.patientName).toBe("Sara Noor");
    expect(mockPrisma.patient_body_charts.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          clinic_id: CLINIC_ID,
          patient_id: PATIENT_ID,
          share_with_patient: true,
        },
      }),
    );
  });

  it("getPatientBodyCharts scopes allowedDiagramKeys to tenant_registrations.specialty_id, ignores disallowed requestedDiagramKey, and preserves legacy snapshots", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockPrisma.clinics.findUnique.mockResolvedValue({
      specialty_id: CARDIO_SPEC_ID,
    });
    mockPrisma.doctor_specialties.findMany.mockResolvedValue([
      { specialty_id: CARDIO_SPEC_ID },
    ]);
    mockPrisma.specialties.findMany.mockResolvedValue([
      DENTISTRY_SPECIALTY,
      CARDIOLOGY_SPECIALTY,
    ]);
    mockPrisma.patient_body_charts.findMany.mockResolvedValue([
      {
        id: "99999999-9999-4999-8999-999999999999",
        clinic_id: CLINIC_ID,
        patient_id: PATIENT_ID,
        specialty_id: CARDIO_SPEC_ID,
        diagram_key: "cardiology",
        encounter_id: ENCOUNTER_ID,
        appointment_id: APPT_ID,
        doctor_id: DOCTOR_ID,
        version: 1,
        title: null,
        overall_notes: "Legacy cardio snapshot",
        chart_data: createEmptyBodyChartData("cardiology"),
        animated_svg: "<svg></svg>",
        share_with_patient: true,
        created_at: new Date("2026-11-20T10:00:00Z"),
        updated_at: new Date("2026-11-20T10:00:00Z"),
        profiles: { full_name: "Dr. Cardio" },
      },
    ]);

    const context = await getPatientBodyCharts(PATIENT_ID, "cardiology");
    expect(context.allowedDiagramKeys).toEqual(["dentistry"]);
    expect(context.defaultDiagramKey).toBe("dentistry");
    expect(context.clinicSpecialty?.id).toBe(SPEC_ID);
    expect(context.snapshots).toHaveLength(1);
    expect(context.snapshots[0]?.diagram_key).toBe("cardiology");
  });

  it("getPatientBodyCharts falls back to clinics.specialty_id then general_body when registration specialty_id is null", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockRequireTenantInfo.mockResolvedValue({
      clinicId: CLINIC_ID,
      branchId: null,
      profileId: DOCTOR_ID,
      role: "doctor",
      fullName: "Dr. Cardio",
      email: "cardio@clinic.com",
      clinicName: "Heart Clinic",
      clinicSpecialtyId: CARDIO_SPEC_ID,
      registrationSpecialtyId: null,
    });
    mockPrisma.clinics.findUnique.mockResolvedValue({
      specialty_id: CARDIO_SPEC_ID,
    });
    mockPrisma.doctor_specialties.findMany.mockResolvedValue([]);
    mockPrisma.specialties.findMany.mockResolvedValue([CARDIOLOGY_SPECIALTY]);
    mockPrisma.patient_body_charts.findMany.mockResolvedValue([]);

    const clinicFallback = await getPatientBodyCharts(PATIENT_ID);
    expect(clinicFallback.allowedDiagramKeys).toEqual(["cardiology"]);
    expect(clinicFallback.defaultDiagramKey).toBe("cardiology");

    mockPrisma.clinics.findUnique.mockResolvedValue({ specialty_id: null });
    const generalFallback = await getPatientBodyCharts(PATIENT_ID, "dentistry");
    expect(generalFallback.allowedDiagramKeys).toEqual(["general_body"]);
    expect(generalFallback.defaultDiagramKey).toBe("general_body");
    expect(generalFallback.clinicSpecialty).toBeNull();
  });

  it("rejects savePatientBodyChart when diagramKey does not match tenant registration specialty", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "cardiology",
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("cardiology"),
    });

    expect(res).toEqual({
      error:
        "Selected diagram is not allowed for this clinic's registered specialty",
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects savePatientBodyChart when submitted specialtyId mismatches tenant registration specialty", async () => {
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });

    const res = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "dentistry",
      specialtyId: CARDIO_SPEC_ID,
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("dentistry"),
    });

    expect(res).toEqual({
      error:
        "Selected specialty does not match this clinic's registered specialty",
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("allows general_body save and rejects non-general diagrams when tenant and clinic specialties are both null", async () => {
    mockRequireTenantInfo.mockResolvedValue({
      clinicId: CLINIC_ID,
      branchId: null,
      profileId: DOCTOR_ID,
      role: "doctor",
      fullName: "Dr. General",
      email: "general@clinic.com",
      clinicName: "General Clinic",
      clinicSpecialtyId: null,
      registrationSpecialtyId: null,
    });
    mockPrisma.clinics.findUnique.mockResolvedValue({ specialty_id: null });
    mockPrisma.specialties.findMany.mockResolvedValue([]);
    mockPrisma.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      first_name: "Ali",
      last_name: "Hassan",
    });
    mockPrisma.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "scheduled",
      branch_id: null,
    });
    mockTx.patient_body_charts.findFirst.mockResolvedValue(null);
    mockTx.patient_body_charts.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: "55555555-5555-4555-8555-555555555555",
        ...data,
        created_at: new Date("2026-11-27T12:00:00Z"),
        updated_at: new Date("2026-11-27T12:00:00Z"),
        profiles: { full_name: "Dr. General" },
      }),
    );

    const disallowedRes = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "dentistry",
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("dentistry"),
    });
    expect(disallowedRes).toEqual({
      error:
        "Selected diagram is not allowed for this clinic's registered specialty",
    });

    const allowedRes = await savePatientBodyChart({
      patientId: PATIENT_ID,
      appointmentId: APPT_ID,
      diagramKey: "general_body",
      shareWithPatient: true,
      locale: "en",
      chartData: createEmptyBodyChartData("general_body"),
    });
    expect("success" in allowedRes && allowedRes.success).toBe(true);
  });

  it("attachAppointmentBodyChartToEncounter links an already-saved appointment snapshot without creating duplicates", async () => {
    const EXISTING_CHART_ID = "88888888-8888-4888-8888-888888888888";
    mockPrisma.encounters.findFirst.mockResolvedValue({
      id: ENCOUNTER_ID,
      patient_id: PATIENT_ID,
    });
    mockPrisma.patient_body_charts.findFirst
      .mockResolvedValueOnce(null) // not yet attached to encounter
      .mockResolvedValueOnce({ id: EXISTING_CHART_ID }); // unattached appointment snapshot
    mockPrisma.patient_body_charts.update.mockResolvedValue({
      id: EXISTING_CHART_ID,
    });

    const res = await attachAppointmentBodyChartToEncounter({
      appointmentId: APPT_ID,
      encounterId: ENCOUNTER_ID,
    });

    expect(res).toEqual({ success: true, chartId: EXISTING_CHART_ID });
    expect(mockPrisma.patient_body_charts.update).toHaveBeenCalledWith({
      where: { id: EXISTING_CHART_ID },
      data: { encounter_id: ENCOUNTER_ID },
      select: { id: true },
    });
    expect(mockTx.patient_body_charts.create).not.toHaveBeenCalled();

    // Idempotent when already attached
    mockPrisma.patient_body_charts.findFirst.mockResolvedValueOnce({
      id: EXISTING_CHART_ID,
    });
    const resAgain = await attachAppointmentBodyChartToEncounter({
      appointmentId: APPT_ID,
      encounterId: ENCOUNTER_ID,
    });
    expect(resAgain).toEqual({
      success: true,
      chartId: EXISTING_CHART_ID,
      alreadyAttached: true,
    });
  });
});
