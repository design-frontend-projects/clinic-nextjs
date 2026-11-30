import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockRequireTenantInfo,
  mockGetTenantInfo,
  mockRequirePermission,
  mockRbacHasPermission,
  mockLogClinicalAudit,
  mockFindClinicDuplicate,
  prismaMock,
} = vi.hoisted(() => ({
  mockRequireTenantInfo: vi.fn(),
  mockGetTenantInfo: vi.fn(),
  mockRequirePermission: vi.fn(),
  mockRbacHasPermission: vi.fn(),
  mockLogClinicalAudit: vi.fn(),
  mockFindClinicDuplicate: vi.fn(),
  prismaMock: {
    patients: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    profiles: {
      update: vi.fn(),
    },
    patient_allergies: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    patient_conditions: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    patient_guardians: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    audit_logs: {
      findMany: vi.fn(),
    },
    appointments: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    encounters: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/auth", () => ({
  requireTenantInfo: mockRequireTenantInfo,
  getTenantInfo: mockGetTenantInfo,
}));
vi.mock("@/lib/permissions", () => ({
  requirePermission: mockRequirePermission,
}));
vi.mock("@/lib/rbac", async () => {
  const actual = await vi.importActual<typeof import("@/lib/rbac")>("@/lib/rbac");
  return {
    ...actual,
    hasPermission: mockRbacHasPermission,
  };
});
vi.mock("@/lib/clinical-audit", () => ({
  logClinicalAudit: mockLogClinicalAudit,
}));
vi.mock("@/lib/user-creation", () => ({
  findClinicDuplicate: mockFindClinicDuplicate,
  duplicateMessage: vi.fn(() => "Duplicate contact"),
  generateTempPassword: vi.fn(() => "TmpPass1234!"),
}));
vi.mock("@/lib/invitations", () => ({
  createUserAccount: vi.fn(),
  rollbackAuthUser: vi.fn(),
}));
vi.mock("@/lib/patient-auth", () => ({
  requireCurrentPatient: vi.fn(),
}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { EvaluationService } from "@/features/rbac/services/evaluation.service";
import { PRACTITIONER_ONLY_PERMISSIONS } from "@/lib/rbac";
import {
  addPatientAllergy,
  addPatientCondition,
  addPatientGuardian,
  archivePatient,
  getPatient,
  restorePatient,
  searchPatients,
  updatePatientRecord,
} from "../patient";

const CLINIC_A = "11111111-1111-4111-8111-111111111111";
const BRANCH_1 = "22222222-2222-4222-8222-222222222222";
const PATIENT_1 = "33333333-3333-4333-8333-333333333333";

function makePatientDbRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PATIENT_1,
    clinic_id: CLINIC_A,
    branch_id: BRANCH_1,
    patient_number: "PT-00001",
    first_name: "Sara",
    middle_name: "M",
    last_name: "Ali",
    preferred_name: null,
    email: "sara@example.com",
    phone: "+201001234567",
    secondary_phone: null,
    gender: "female",
    date_of_birth: new Date("1992-05-10"),
    national_id: "29205101234567",
    nationality: "Egyptian",
    marital_status: "single",
    occupation: "Engineer",
    blood_type: "A+",
    preferred_contact_method: "phone",
    preferred_language: "en",
    phone_verified: false,
    email_verified: false,
    address: "10 Nile St, Cairo",
    country: "Egypt",
    state_governorate: "Cairo",
    city: "Cairo",
    district: "Maadi",
    street: "10 Nile St",
    building_number: "10",
    apartment_unit: "4",
    postal_code: "11728",
    address_notes: null,
    emergency_contact_name: "Mona Ali",
    emergency_contact_relationship: "Mother",
    emergency_contact_phone: "+201009998877",
    emergency_contact_alt_phone: null,
    emergency_contact_notes: "Call first",
    status: "active",
    archived_at: null,
    deceased_at: null,
    created_at: new Date("2026-01-01T10:00:00Z"),
    profile_id: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequirePermission.mockResolvedValue(true);
  mockRbacHasPermission.mockResolvedValue(true);
  mockFindClinicDuplicate.mockResolvedValue(null);
  mockRequireTenantInfo.mockResolvedValue({
    userId: "user-1",
    orgId: null,
    profileId: "profile-1",
    role: "doctor",
    fullName: "Dr. Test",
    email: "doctor@clinic.test",
    profileStatus: "active",
    is_profile_completed: true,
    is_owner: false,
    clinicId: CLINIC_A,
    clinicName: "Clinic A",
    clinicStatus: "active",
    subscriptionPlan: "pro",
    branchId: BRANCH_1,
    branchName: "Main",
    branchLocked: false,
    auth_user_id: "user-1",
    access: { allowed: true, warning: null },
  });
});

describe("RBAC singular/plural permission alias compatibility & admin signing restriction", () => {
  it("matches singular and plural patient/appointment aliases bidirectionally", async () => {
    const mockRepo = {
      findTenantPermissions: vi.fn().mockResolvedValue([]),
      findUserPermissions: vi.fn().mockResolvedValue([
        {
          id: "u1",
          is_deny: false,
          expires_at: null,
          permissions: { id: "p1", name: "patient.read" },
        },
        {
          id: "u2",
          is_deny: false,
          expires_at: null,
          permissions: { id: "p2", name: "patients.archive" },
        },
      ]),
      findUserRoles: vi.fn().mockResolvedValue([]),
      findRoleHierarchy: vi.fn().mockResolvedValue([]),
      findRolePermissions: vi.fn().mockResolvedValue([]),
      findPermissions: vi.fn().mockResolvedValue([]),
    };

    const evaluator = new EvaluationService(mockRepo as never);
    const viewRes = await evaluator.evaluatePermission(CLINIC_A, "p1", "patients.view");
    const deleteRes = await evaluator.evaluatePermission(CLINIC_A, "p1", "patient.delete");

    expect(viewRes.allowed).toBe(true);
    expect(deleteRes.allowed).toBe(true);
  });

  it("excludes encounter signing/closure/amendment from unconditional admin bypass", () => {
    expect(PRACTITIONER_ONLY_PERMISSIONS.has("encounters.sign")).toBe(true);
    expect(PRACTITIONER_ONLY_PERMISSIONS.has("encounters.close")).toBe(true);
    expect(PRACTITIONER_ONLY_PERMISSIONS.has("encounters.amend")).toBe(true);
    expect(PRACTITIONER_ONLY_PERMISSIONS.has("patients.view")).toBe(false);
  });
});

describe("Phase 1 Patient Management Server Actions", () => {
  it("masks national_id and blood_type when caller lacks view_identifiers and view_sensitive", async () => {
    mockRbacHasPermission.mockImplementation(async (perm: string) => {
      if (perm === "patients.view_identifiers") return false;
      if (perm === "patients.view_sensitive") return false;
      return true;
    });
    prismaMock.patients.findFirst.mockResolvedValue(makePatientDbRow());

    const patient = await getPatient(PATIENT_1);

    expect(patient).not.toBeNull();
    expect(patient?.national_id).toBe("**********4567");
    expect(patient?.blood_type).toBeNull();
    expect(patient?.emergency_contact_notes).toBeNull();
  });

  it("enforces clinic isolation and returns null when patient belongs to another clinic", async () => {
    prismaMock.patients.findFirst.mockResolvedValue(null);

    const patient = await getPatient(PATIENT_1);

    expect(patient).toBeNull();
    expect(prismaMock.patients.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: PATIENT_1,
          clinic_id: CLINIC_A,
        }),
      }),
    );
  });

  it("supports paginated searchPatients with branch-lock enforcement", async () => {
    mockRequireTenantInfo.mockResolvedValueOnce({
      clinicId: CLINIC_A,
      branchId: BRANCH_1,
      branchLocked: true,
      profileId: "staff-1",
      role: "receptionist",
    });
    mockRbacHasPermission.mockImplementation(async (perm: string) => {
      if (perm === "patients.view_all_branches") return false;
      if (perm === "patients.view_identifiers") return false;
      return true;
    });
    prismaMock.patients.findMany.mockResolvedValue([makePatientDbRow()]);
    prismaMock.patients.count.mockResolvedValue(1);

    const res = await searchPatients({ search: "PT-00001", page: 1, pageSize: 10 });

    expect(res.total).toBe(1);
    expect(res.items[0]?.patient_number).toBe("PT-00001");
    expect(prismaMock.patients.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_A,
          branch_id: BRANCH_1,
        }),
        skip: 0,
        take: 10,
      }),
    );
  });

  it("updates structured address and logs audit on updatePatientRecord", async () => {
    prismaMock.patients.findFirst.mockResolvedValue(makePatientDbRow());
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({ city: "Giza", street: "Pyramids Rd", address: "10, Pyramids Rd, Maadi, Giza, Cairo, Egypt" }),
    );

    const res = await updatePatientRecord(PATIENT_1, {
      city: "Giza",
      street: "Pyramids Rd",
    });

    expect("success" in res && res.success).toBe(true);
    expect(mockLogClinicalAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        clinicId: CLINIC_A,
        action: "patient.updated",
        entityId: PATIENT_1,
      }),
    );
  });

  it("allows updating a portal-linked patient when email and phone are unchanged", async () => {
    const portalPatient = makePatientDbRow({ profile_id: "profile-patient-1" });
    prismaMock.patients.findFirst.mockResolvedValue(portalPatient);
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({ profile_id: "profile-patient-1", city: "Alexandria" }),
    );

    const res = await updatePatientRecord(PATIENT_1, {
      email: "  SARA@EXAMPLE.COM ",
      phone: "+201001234567",
      city: "Alexandria",
    });

    expect("success" in res && res.success).toBe(true);
    expect(mockFindClinicDuplicate).not.toHaveBeenCalled();
  });

  it("excludes linked profile_id on duplicate check and syncs full_name and phone atomically", async () => {
    const portalPatient = makePatientDbRow({ profile_id: "profile-patient-1" });
    prismaMock.patients.findFirst.mockResolvedValue(portalPatient);
    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock),
    );
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({
        profile_id: "profile-patient-1",
        first_name: "Sarah",
        phone: "+201009999999",
      }),
    );
    prismaMock.profiles.update.mockResolvedValue({ id: "profile-patient-1" });

    const res = await updatePatientRecord(PATIENT_1, {
      first_name: "Sarah",
      phone: "+201009999999",
    });

    expect("success" in res && res.success).toBe(true);
    expect(mockFindClinicDuplicate).toHaveBeenCalledWith({
      clinicId: CLINIC_A,
      email: undefined,
      phone: "+201009999999",
      excludePatientId: PATIENT_1,
      excludeProfileId: "profile-patient-1",
    });
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(prismaMock.profiles.update).toHaveBeenCalledWith({
      where: { id: "profile-patient-1" },
      data: {
        full_name: "Sarah Ali",
        phone: "+201009999999",
      },
    });
  });

  it("rejects email changes for portal-linked patients", async () => {
    prismaMock.patients.findFirst.mockResolvedValue(
      makePatientDbRow({ profile_id: "profile-patient-1" }),
    );

    const res = await updatePatientRecord(PATIENT_1, {
      email: "different@example.com",
    });

    expect(res).toEqual({
      error:
        "Email address cannot be changed once a patient has a portal account.",
    });
    expect(prismaMock.patients.update).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("checks duplicates only when email changes for non-portal patients", async () => {
    prismaMock.patients.findFirst.mockResolvedValue(
      makePatientDbRow({ profile_id: null }),
    );
    mockFindClinicDuplicate.mockResolvedValueOnce({
      field: "email",
      source: "patients",
    });

    const conflictRes = await updatePatientRecord(PATIENT_1, {
      email: "new@example.com",
    });
    expect("error" in conflictRes).toBe(true);
    expect(mockFindClinicDuplicate).toHaveBeenCalledWith({
      clinicId: CLINIC_A,
      email: "new@example.com",
      phone: undefined,
      excludePatientId: PATIENT_1,
      excludeProfileId: undefined,
    });

    mockFindClinicDuplicate.mockClear();
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({ profile_id: null, occupation: "Architect" }),
    );

    const okRes = await updatePatientRecord(PATIENT_1, {
      email: "sara@example.com",
      occupation: "Architect",
    });
    expect("success" in okRes && okRes.success).toBe(true);
    expect(mockFindClinicDuplicate).not.toHaveBeenCalled();
  });

  it("ignores national_id, blood_type, and emergency_contact_notes when caller lacks view permissions", async () => {
    mockRbacHasPermission.mockImplementation(async (perm: string) => {
      if (perm === "patients.view_identifiers") return false;
      if (perm === "patients.view_sensitive") return false;
      return true;
    });
    prismaMock.patients.findFirst.mockResolvedValue(makePatientDbRow());
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({ occupation: "Designer" }),
    );

    const res = await updatePatientRecord(PATIENT_1, {
      occupation: "Designer",
      national_id: "**********4567",
      blood_type: "O+",
      emergency_contact_notes: "",
    });

    expect("success" in res && res.success).toBe(true);
    const updateCall = prismaMock.patients.update.mock.calls[0]?.[0];
    expect(updateCall?.data).toEqual(
      expect.objectContaining({ occupation: "Designer" }),
    );
    expect(updateCall?.data).not.toHaveProperty("national_id");
    expect(updateCall?.data).not.toHaveProperty("blood_type");
    expect(updateCall?.data).not.toHaveProperty("emergency_contact_notes");
  });

  it("archives and restores a patient without destroying clinical history", async () => {
    prismaMock.patients.findFirst.mockResolvedValue(makePatientDbRow());
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({ status: "archived", archived_at: new Date() }),
    );

    const archiveRes = await archivePatient(PATIENT_1, "Moved away");
    expect("success" in archiveRes && archiveRes.success).toBe(true);
    expect(prismaMock.patients.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "archived" }),
      }),
    );

    prismaMock.patients.findFirst.mockResolvedValue(
      makePatientDbRow({ status: "archived" }),
    );
    prismaMock.patients.update.mockResolvedValue(
      makePatientDbRow({ status: "active", archived_at: null }),
    );

    const restoreRes = await restorePatient(PATIENT_1);
    expect("success" in restoreRes && restoreRes.success).toBe(true);
    expect(prismaMock.patients.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "active", archived_at: null }),
      }),
    );
  });

  it("manages patient allergies, validates condition dates, and sets primary guardian atomically", async () => {
    prismaMock.patients.findFirst.mockResolvedValue({ id: PATIENT_1 });

    prismaMock.patient_allergies.create.mockResolvedValue({
      id: "44444444-4444-4444-8444-444444444444",
      clinic_id: CLINIC_A,
      patient_id: PATIENT_1,
      allergen: "Penicillin",
      allergy_type: "drug",
      severity: "severe",
      reaction: "Anaphylaxis",
      clinical_status: "active",
      onset_date: null,
      notes: null,
      created_at: new Date("2026-01-01T10:00:00Z"),
    });

    const allergyRes = await addPatientAllergy(PATIENT_1, {
      allergen: "Penicillin",
      allergy_type: "drug",
      severity: "severe",
      reaction: "Anaphylaxis",
      clinical_status: "active",
    });
    expect("success" in allergyRes && allergyRes.success).toBe(true);

    // Invalid condition dates (resolved_date < onset_date)
    const badConditionRes = await addPatientCondition(PATIENT_1, {
      name: "Asthma",
      category: "chronic",
      clinical_status: "active",
      verification_status: "confirmed",
      onset_date: "2025-05-01",
      resolved_date: "2024-01-01",
    });
    expect("error" in badConditionRes).toBe(true);

    prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
      fn(prismaMock),
    );
    prismaMock.patient_guardians.updateMany.mockResolvedValue({ count: 0 });
    prismaMock.patient_guardians.create.mockResolvedValue({
      id: "55555555-5555-4555-8555-555555555555",
      clinic_id: CLINIC_A,
      patient_id: PATIENT_1,
      full_name: "Mona Ali",
      relationship: "Mother",
      phone: "+201009998877",
      alt_phone: null,
      email: null,
      national_id: null,
      is_primary: true,
      is_emergency_contact: true,
      is_legal_guardian: true,
      address: null,
      notes: null,
      created_at: new Date("2026-01-01T10:00:00Z"),
    });

    const guardianRes = await addPatientGuardian(PATIENT_1, {
      full_name: "Mona Ali",
      relationship: "Mother",
      phone: "+201009998877",
      is_primary: true,
      is_emergency_contact: true,
      is_legal_guardian: true,
    });
    expect("success" in guardianRes && guardianRes.success).toBe(true);
    expect(prismaMock.patient_guardians.updateMany).toHaveBeenCalled();
  });
});
