import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  patients: {
    findFirst: vi.fn(),
  },
  appointments: {
    create: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/invitations", () => ({
  createUserAccount: vi.fn(),
  rollbackAuthUser: vi.fn(),
}));
vi.mock("@/lib/user-creation", () => ({
  findClinicDuplicate: vi.fn(),
  duplicateMessage: vi.fn(),
}));

import { createAppointmentForScope } from "@/lib/appointment-service";

const CLINIC_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const PATIENT_ID = "33333333-3333-4333-8333-333333333333";
const DOCTOR_ID = "44444444-4444-4444-8444-444444444444";

const SCOPE = { clinicId: CLINIC_ID, branchId: BRANCH_ID };
const BASE_INPUT = {
  patient_id: PATIENT_ID,
  doctor_id: DOCTOR_ID,
  appointment_date: "2028-06-15T10:00:00.000Z",
  notes: "Checkup",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createAppointmentForScope", () => {
  it("creates an appointment when patient is active and non-deleted", async () => {
    prismaMock.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      status: "active",
      deleted_at: null,
    });
    prismaMock.appointments.create.mockResolvedValue({ id: "appt-1" });

    const created = await createAppointmentForScope(SCOPE, BASE_INPUT);

    expect(created).toEqual({ id: "appt-1" });
    expect(prismaMock.appointments.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clinic_id: CLINIC_ID,
          branch_id: BRANCH_ID,
          patient_id: PATIENT_ID,
          doctor_id: DOCTOR_ID,
          status: "scheduled",
        }),
      }),
    );
  });

  it("throws when patient is missing or soft-deleted", async () => {
    prismaMock.patients.findFirst.mockResolvedValueOnce(null);
    await expect(createAppointmentForScope(SCOPE, BASE_INPUT)).rejects.toThrow(
      "Selected patient was not found in this clinic.",
    );

    prismaMock.patients.findFirst.mockResolvedValueOnce({
      id: PATIENT_ID,
      status: "active",
      deleted_at: new Date(),
    });
    await expect(createAppointmentForScope(SCOPE, BASE_INPUT)).rejects.toThrow(
      "Selected patient was not found in this clinic.",
    );
    expect(prismaMock.appointments.create).not.toHaveBeenCalled();
  });

  it("throws when patient is archived, inactive, or deceased", async () => {
    prismaMock.patients.findFirst.mockResolvedValueOnce({
      id: PATIENT_ID,
      status: "archived",
      deleted_at: null,
    });
    await expect(createAppointmentForScope(SCOPE, BASE_INPUT)).rejects.toThrow(
      "Cannot create an appointment for an archived patient.",
    );

    prismaMock.patients.findFirst.mockResolvedValueOnce({
      id: PATIENT_ID,
      status: "inactive",
      deleted_at: null,
    });
    await expect(createAppointmentForScope(SCOPE, BASE_INPUT)).rejects.toThrow(
      "Only active patients can be booked for appointments.",
    );

    prismaMock.patients.findFirst.mockResolvedValueOnce({
      id: PATIENT_ID,
      status: "deceased",
      deleted_at: null,
    });
    await expect(createAppointmentForScope(SCOPE, BASE_INPUT)).rejects.toThrow(
      "Only active patients can be booked for appointments.",
    );

    expect(prismaMock.appointments.create).not.toHaveBeenCalled();
  });
});
