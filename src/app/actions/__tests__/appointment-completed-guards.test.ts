import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  appointments: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/db/tenant-context", () => ({
  getTenantDb: () => prismaMock,
  runWithTenantSchema: vi.fn((_schema: string, fn: () => unknown) => fn()),
  syncCoreTenantMembership: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  getTenantInfo: vi.fn(),
  requireTenantInfo: vi.fn(),
}));
vi.mock("@/lib/permissions", () => ({ requirePermission: vi.fn() }));
vi.mock("@/i18n/routing", () => ({
  redirect: vi.fn(),
  Link: vi.fn(),
  usePathname: vi.fn(),
  useRouter: vi.fn(),
  getPathname: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { requireTenantInfo } from "@/lib/auth";
import { requirePermission } from "@/lib/permissions";
import { COMPLETED_APPOINTMENT_LOCKED_ERROR } from "@/lib/appointments/date-filter";
import { updateAppointmentStatus } from "@/app/actions/admin";
import { getDoctorAppointments } from "@/app/actions/doctor";
import {
  checkInStaffAppointment,
  updateStaffAppointmentStatus,
} from "@/app/actions/staff";

const mockRequireTenant = vi.mocked(requireTenantInfo);
const mockRequirePermission = vi.mocked(requirePermission);

const CLINIC_ID = "11111111-1111-4111-8111-111111111111";
const DOCTOR_ID = "44444444-4444-4444-8444-444444444444";
const APPT_ID = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequirePermission.mockResolvedValue(undefined as never);
  mockRequireTenant.mockResolvedValue({
    userId: "user-1",
    orgId: null,
    profileId: DOCTOR_ID,
    role: "owner",
    fullName: "Owner",
    email: "owner@clinic.test",
    is_profile_completed: true,
    is_owner: true,
    clinicId: CLINIC_ID,
    clinicName: "Test Clinic",
    subscriptionPlan: "pro",
    branchId: null,
    branchLocked: false,
    schemaName: "public",
    coreTenantId: CLINIC_ID,
  } as never);
});

describe("completed appointment server guards & doctor filtering", () => {
  it("blocks admin updateAppointmentStatus on completed appointments", async () => {
    prismaMock.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "completed",
    });

    await expect(updateAppointmentStatus(APPT_ID, "scheduled")).rejects.toThrow(
      COMPLETED_APPOINTMENT_LOCKED_ERROR,
    );
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("blocks staff checkInStaffAppointment and updateStaffAppointmentStatus on completed appointments", async () => {
    prismaMock.appointments.findFirst.mockResolvedValue({
      id: APPT_ID,
      status: "completed",
    });

    await expect(checkInStaffAppointment(APPT_ID)).rejects.toThrow(
      COMPLETED_APPOINTMENT_LOCKED_ERROR,
    );
    await expect(
      updateStaffAppointmentStatus(APPT_ID, "cancelled"),
    ).rejects.toThrow(COMPLETED_APPOINTMENT_LOCKED_ERROR);
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("applies search, from, and to filters in getDoctorAppointments", async () => {
    prismaMock.appointments.findMany.mockResolvedValue([]);

    await getDoctorAppointments({
      mode: "all",
      from: "2026-12-01",
      to: "2026-12-07",
      status: "completed",
      search: "Nour",
    });

    expect(prismaMock.appointments.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_ID,
          doctor_id: DOCTOR_ID,
          deleted_at: null,
          status: "completed",
          appointment_date: {
            gte: new Date(2026, 11, 1, 0, 0, 0, 0),
            lte: new Date(2026, 11, 7, 23, 59, 59, 999),
          },
          OR: expect.any(Array),
        }),
        orderBy: { appointment_date: "desc" },
        take: 150,
      }),
    );
  });
});
