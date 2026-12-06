import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  appointments: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  patients: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  profiles: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  clinic_branches: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
  billing_catalog_items: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/auth", () => ({ requireTenantInfo: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ hasPermission: vi.fn() }));
vi.mock("@/lib/patient-auth", () => ({ requireCurrentPatient: vi.fn() }));
vi.mock("@/lib/appointment-service", () => ({
  registerPatientWithAppointmentForScope: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { requireTenantInfo } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { requireCurrentPatient } from "@/lib/patient-auth";
import { revalidatePath } from "next/cache";
import { COMPLETED_APPOINTMENT_LOCKED_ERROR } from "@/lib/appointments/date-filter";
import {
  cancelBooking,
  createBooking,
  getBookingById,
  getBookingContext,
  getBookings,
  searchBookingPatients,
  updateBooking,
} from "@/app/actions/booking";

const mockRequireTenant = vi.mocked(requireTenantInfo);
const mockHasPermission = vi.mocked(hasPermission);
const mockRequirePatient = vi.mocked(requireCurrentPatient);
const mockRevalidatePath = vi.mocked(revalidatePath);

const CLINIC_ID = "11111111-1111-4111-8111-111111111111";
const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
const PATIENT_ID = "33333333-3333-4333-8333-333333333333";
const DOCTOR_ID = "44444444-4444-4444-8444-444444444444";
const BOOKING_ID = "55555555-5555-4555-8555-555555555555";
const CATALOG_ITEM_ID = "88888888-8888-4888-8888-888888888888";
const CATALOG_ITEM_ID_2 = "99999999-9999-4999-8999-999999999991";

// Local-time future working weekday (Thursday, June 15, 2028 at 10:00)
const FUTURE_DATE = new Date(2028, 5, 15, 10, 0, 0, 0);
const PAST_DATE = new Date(2020, 0, 10, 10, 0, 0, 0);

function makeDoctorProfileRow(overrides: Record<string, unknown> = {}) {
  return {
    id: DOCTOR_ID,
    full_name: "Dr. Ahmed",
    specialty: "Cardiology",
    email: "ahmed@clinic.test",
    status: "active",
    branch_id: BRANCH_ID,
    available_from: "09:00",
    available_to: "17:00",
    slot_duration_minutes: 30,
    available_days: [0, 1, 2, 3, 4],
    profile_branches: [{ branch_id: BRANCH_ID }],
    ...overrides,
  };
}

function makeTenant(overrides: Record<string, unknown> = {}) {
  return {
    userId: "user-1",
    orgId: null,
    profileId: "profile-1",
    role: "staff",
    fullName: "Staff User",
    email: "staff@clinic.test",
    is_profile_completed: true,
    is_owner: false,
    clinicId: CLINIC_ID,
    clinicName: "Test Clinic",
    subscriptionPlan: "pro",
    branchId: BRANCH_ID,
    branchName: "Main Branch",
    branchLocked: true,
    auth_user_id: "user-1",
    ...overrides,
  } as Awaited<ReturnType<typeof requireTenantInfo>>;
}

function makeAppointmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: BOOKING_ID,
    clinic_id: CLINIC_ID,
    branch_id: BRANCH_ID,
    patient_id: PATIENT_ID,
    doctor_id: DOCTOR_ID,
    appointment_date: FUTURE_DATE,
    status: "scheduled",
    notes: "Follow-up",
    checked_in_at: null,
    created_at: new Date("2026-11-20T08:00:00.000Z"),
    updated_at: new Date("2026-11-20T08:00:00.000Z"),
    patients: {
      id: PATIENT_ID,
      first_name: "Sara",
      last_name: "Ali",
      phone: "01001234567",
      email: "sara@example.com",
    },
    profiles: {
      id: DOCTOR_ID,
      full_name: "Dr. Ahmed",
      specialty: "Cardiology",
      email: "ahmed@clinic.test",
    },
    branches: {
      id: BRANCH_ID,
      name: "Main Branch",
    },
    catalog_item_id: null,
    billing_catalog_items: null,
    review: null,
    _count: {
      encounters: 0,
      lab_orders: 0,
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHasPermission.mockResolvedValue(true);
  mockRequireTenant.mockResolvedValue(makeTenant({ role: "staff" }));
  prismaMock.billing_catalog_items.findMany.mockResolvedValue([]);
  mockRequirePatient.mockResolvedValue({
    tenant: makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    patient: { id: PATIENT_ID, status: "active", deleted_at: null } as never,
  });
});

describe("booking server actions", () => {
  it("scopes getBookings to the logged-in patient record", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findMany.mockResolvedValue([makeAppointmentRow()]);
    prismaMock.appointments.count.mockResolvedValue(1);
    prismaMock.appointments.groupBy.mockResolvedValue([
      { status: "scheduled", _count: { _all: 1 } },
    ]);

    const result = await getBookings();

    expect(result.items).toHaveLength(1);
    expect(prismaMock.appointments.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_ID,
          patient_id: PATIENT_ID,
        }),
      }),
    );
  });

  it("returns null from getBookingById for invalid UUIDs without hitting Prisma", async () => {
    const result = await getBookingById("not-a-uuid");
    expect(result).toBeNull();
    expect(prismaMock.appointments.findFirst).not.toHaveBeenCalled();
  });

  it("rejects patient self-booking in the past", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );

    const res = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: PAST_DATE.toISOString(),
    });

    expect(res).toEqual({ error: "Cannot book an appointment in the past." });
    expect(prismaMock.appointments.create).not.toHaveBeenCalled();
  });

  it("rejects createBooking when doctor has a conflict within their configured slot duration", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.profiles.findFirst.mockResolvedValue(
      makeDoctorProfileRow({ slot_duration_minutes: 15 }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue({ id: "existing-appt" });

    const res = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });

    expect(res).toEqual({
      error:
        "This doctor already has an appointment within 15 minutes of the selected time. Please choose another slot.",
    });
    expect(prismaMock.appointments.create).not.toHaveBeenCalled();
  });

  it("rejects createBooking for inactive doctors, off-days, and outside-hours times", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );

    // Inactive doctor
    prismaMock.profiles.findFirst.mockResolvedValueOnce(
      makeDoctorProfileRow({ status: "inactive" }),
    );
    const inactiveRes = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });
    expect(inactiveRes).toEqual({
      error: "Selected doctor is currently inactive and unavailable for booking.",
    });

    // Day off (Friday June 16, 2028)
    prismaMock.profiles.findFirst.mockResolvedValueOnce(makeDoctorProfileRow());
    const fridayDate = new Date(2028, 5, 16, 10, 0, 0, 0);
    const offDayRes = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: fridayDate.toISOString(),
    });
    expect(offDayRes).toEqual({
      error: "Selected doctor is not available on this day of the week.",
    });

    // Outside working hours (08:00 when doctor starts at 09:00)
    prismaMock.profiles.findFirst.mockResolvedValueOnce(makeDoctorProfileRow());
    const earlyDate = new Date(2028, 5, 15, 8, 0, 0, 0);
    const earlyRes = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: earlyDate.toISOString(),
    });
    expect(earlyRes).toEqual({
      error:
        "Selected time is outside this doctor's working hours (09:00 - 17:00).",
    });
  });

  it("returns active and inactive doctors with schedule metadata in getBookingContext", async () => {
    prismaMock.profiles.findMany.mockResolvedValue([
      makeDoctorProfileRow({
        id: "66666666-6666-4666-8666-666666666666",
        full_name: "Dr. Inactive",
        status: "inactive",
        slot_duration_minutes: 15,
      }),
      makeDoctorProfileRow(),
    ]);
    prismaMock.clinic_branches.findMany.mockResolvedValue([
      {
        is_primary: true,
        branches: { id: BRANCH_ID, name: "Main Branch", status: "active" },
      },
    ]);

    const ctx = await getBookingContext();
    expect(ctx.doctors).toHaveLength(2);
    expect(ctx.doctors[0].status).toBe("active");
    expect(ctx.doctors[1].status).toBe("inactive");
    expect(ctx.doctors[1].slotDurationMinutes).toBe(15);
    expect(ctx.doctors[0].availableFrom).toBe("09:00");
  });

  it("creates a patient booking and revalidates paths when slot is free", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.profiles.findFirst.mockResolvedValue(makeDoctorProfileRow());
    prismaMock.appointments.findFirst.mockResolvedValue(null);
    prismaMock.appointments.create.mockResolvedValue(makeAppointmentRow());

    const res = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: FUTURE_DATE.toISOString(),
      notes: "Annual checkup",
    });

    expect("success" in res && res.success).toBe(true);
    expect(prismaMock.appointments.create).toHaveBeenCalled();
    expect(mockRevalidatePath).toHaveBeenCalledWith("/booking");
  });

  it("blocks staff without appointment.create from creating bookings", async () => {
    mockHasPermission.mockImplementation(async (perm) => perm === "appointment.read");

    const res = await createBooking({
      patient_id: PATIENT_ID,
      doctor_id: DOCTOR_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });

    expect(res).toEqual({
      error: "You do not have permission to create bookings.",
    });
  });

  it("allows patient to reschedule own future scheduled booking", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    const nextSlot = new Date(2028, 5, 19, 11, 0, 0, 0); // Monday
    prismaMock.profiles.findFirst.mockResolvedValue(makeDoctorProfileRow());
    prismaMock.appointments.findFirst
      .mockResolvedValueOnce(makeAppointmentRow()) // existing fetch
      .mockResolvedValueOnce(null); // conflict check
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({ appointment_date: nextSlot }),
    );

    const res = await updateBooking({
      id: BOOKING_ID,
      appointment_date: nextSlot.toISOString(),
      notes: "Moved to next day",
    });

    expect("success" in res && res.success).toBe(true);
    expect(prismaMock.appointments.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: BOOKING_ID },
        data: expect.objectContaining({
          appointment_date: nextSlot,
          notes: "Moved to next day",
        }),
      }),
    );
  });

  it("blocks patient from modifying a checked_in or completed booking", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ status: "checked_in" }),
    );

    const res = await updateBooking({
      id: BOOKING_ID,
      notes: "Cannot edit",
    });

    expect(res).toEqual({ error: "This booking can no longer be modified." });
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("blocks admin/owner from editing, reopening, checking in, or cancelling a completed booking", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "admin", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ status: "completed" }),
    );

    const detail = await getBookingById(BOOKING_ID);
    expect(detail?.capabilities.canEditDetails).toBe(false);
    expect(detail?.capabilities.canOverrideTerminal).toBe(false);
    expect(detail?.capabilities.lockReason).toBe("completed");

    const editRes = await updateBooking({
      id: BOOKING_ID,
      notes: "Should be blocked",
    });
    expect(editRes).toEqual({ error: COMPLETED_APPOINTMENT_LOCKED_ERROR });

    const reopenRes = await updateBooking({
      id: BOOKING_ID,
      status: "scheduled",
    });
    expect(reopenRes).toEqual({ error: COMPLETED_APPOINTMENT_LOCKED_ERROR });

    const cancelRes = await cancelBooking(BOOKING_ID);
    expect(cancelRes).toEqual({ error: COMPLETED_APPOINTMENT_LOCKED_ERROR });
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("allows admin to override cancelled and no_show booking statuses", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "admin", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findFirst
      .mockResolvedValueOnce(makeAppointmentRow({ status: "cancelled" }))
      .mockResolvedValueOnce(null);
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({ status: "scheduled" }),
    );

    const res = await updateBooking({
      id: BOOKING_ID,
      status: "scheduled",
    });

    expect("success" in res && res.success).toBe(true);
  });

  it("requires appointment.cancel for staff to cancel a booking", async () => {
    mockHasPermission.mockImplementation(
      async (perm) => perm !== "appointment.cancel",
    );
    prismaMock.appointments.findFirst.mockResolvedValue(makeAppointmentRow());

    const res = await cancelBooking(BOOKING_ID);

    expect(res).toEqual({ error: "You cannot cancel this booking." });
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("stamps checked_in_at when transitioning into checked_in", async () => {
    prismaMock.appointments.findFirst.mockResolvedValue(makeAppointmentRow());
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({
        status: "checked_in",
        checked_in_at: new Date(),
      }),
    );

    const res = await updateBooking({
      id: BOOKING_ID,
      status: "checked_in",
    });

    expect("success" in res && res.success).toBe(true);
    expect(prismaMock.appointments.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "checked_in",
          checked_in_at: expect.any(Date),
        }),
      }),
    );
  });

  it("allows non-branch-locked admin/owner to getBookingById and updateBooking even when active branchId cookie is set", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "owner", branchId: BRANCH_ID, branchLocked: false }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ branch_id: "77777777-7777-4777-8777-777777777777" }),
    );
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({ notes: "Updated by owner" }),
    );

    const detail = await getBookingById(BOOKING_ID);
    expect(detail?.id).toBe(BOOKING_ID);
    const getWhere = prismaMock.appointments.findFirst.mock.calls[0]?.[0]?.where;
    expect(getWhere).toEqual({
      id: BOOKING_ID,
      clinic_id: CLINIC_ID,
      deleted_at: null,
    });
    expect(getWhere).not.toHaveProperty("branch_id");

    const updated = await updateBooking({
      id: BOOKING_ID,
      notes: "Updated by owner",
    });
    expect("success" in updated && updated.success).toBe(true);
    const updateFindWhere =
      prismaMock.appointments.findFirst.mock.calls[1]?.[0]?.where;
    expect(updateFindWhere).toEqual({
      id: BOOKING_ID,
      clinic_id: CLINIC_ID,
      deleted_at: null,
    });
    expect(updateFindWhere).not.toHaveProperty("branch_id");
  });

  it("enforces branch_id scoping in getBookingById and updateBooking when branchLocked is true", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "staff", branchId: BRANCH_ID, branchLocked: true }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(makeAppointmentRow());
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({ notes: "Branch scoped" }),
    );

    await getBookingById(BOOKING_ID);
    const getWhere = prismaMock.appointments.findFirst.mock.calls[0]?.[0]?.where;
    expect(getWhere).toEqual({
      id: BOOKING_ID,
      clinic_id: CLINIC_ID,
      branch_id: BRANCH_ID,
      deleted_at: null,
    });

    await updateBooking({ id: BOOKING_ID, notes: "Branch scoped" });
    const updateFindWhere =
      prismaMock.appointments.findFirst.mock.calls[1]?.[0]?.where;
    expect(updateFindWhere).toEqual({
      id: BOOKING_ID,
      clinic_id: CLINIC_ID,
      branch_id: BRANCH_ID,
      deleted_at: null,
    });
  });

  it("strips unexpected patient_id and never updates patient_id in updateBooking", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "admin", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(makeAppointmentRow());
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({ notes: "Notes only" }),
    );

    const payloadWithPatient = {
      id: BOOKING_ID,
      patient_id: "99999999-9999-4999-8999-999999999999",
      notes: "Notes only",
    };

    const res = await updateBooking(
      payloadWithPatient as Parameters<typeof updateBooking>[0],
    );

    expect("success" in res && res.success).toBe(true);
    const updateCallData =
      prismaMock.appointments.update.mock.calls[0]?.[0]?.data;
    expect(updateCallData).toEqual({ notes: "Notes only" });
    expect(updateCallData).not.toHaveProperty("patient_id");
  });

  it("clears checked_in_at to null when admin reverts checked_in back to scheduled", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "admin", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findFirst
      .mockResolvedValueOnce(
        makeAppointmentRow({ status: "checked_in", checked_in_at: new Date() }),
      )
      .mockResolvedValueOnce(null);
    prismaMock.appointments.update.mockResolvedValue(
      makeAppointmentRow({ status: "scheduled", checked_in_at: null }),
    );

    const res = await updateBooking({
      id: BOOKING_ID,
      status: "scheduled",
    });

    expect("success" in res && res.success).toBe(true);
    expect(prismaMock.appointments.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "scheduled",
          checked_in_at: null,
        }),
      }),
    );
  });

  it("returns active catalogItems in getBookingContext for staff and omits them for patients", async () => {
    prismaMock.profiles.findMany.mockResolvedValue([makeDoctorProfileRow()]);
    prismaMock.clinic_branches.findMany.mockResolvedValue([]);
    prismaMock.billing_catalog_items.findMany.mockResolvedValue([
      {
        id: CATALOG_ITEM_ID,
        name_en: "General Consultation",
        name_ar: "استشارة عامة",
        category: "consultation",
        price: 150,
        description: "Standard clinic visit",
        is_active: true,
      },
    ]);

    const staffCtx = await getBookingContext();
    expect(staffCtx.catalogItems).toEqual([
      {
        id: CATALOG_ITEM_ID,
        nameEn: "General Consultation",
        nameAr: "استشارة عامة",
        category: "consultation",
        price: 150,
        description: "Standard clinic visit",
        isActive: true,
      },
    ]);

    vi.clearAllMocks();
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.profiles.findMany.mockResolvedValue([makeDoctorProfileRow()]);
    prismaMock.clinic_branches.findMany.mockResolvedValue([]);

    const patientCtx = await getBookingContext();
    expect(patientCtx.catalogItems).toEqual([]);
    expect(prismaMock.billing_catalog_items.findMany).not.toHaveBeenCalled();
  });

  it("validates and persists active catalog_item_id on staff createBooking and strips it for patients", async () => {
    prismaMock.patients.findFirst.mockResolvedValue({
      id: PATIENT_ID,
      status: "active",
      deleted_at: null,
    });
    prismaMock.profiles.findFirst.mockResolvedValue(makeDoctorProfileRow());
    prismaMock.billing_catalog_items.findFirst.mockResolvedValueOnce({
      id: CATALOG_ITEM_ID,
    });
    prismaMock.appointments.findFirst.mockResolvedValue(null);
    prismaMock.appointments.create.mockResolvedValue(
      makeAppointmentRow({
        catalog_item_id: CATALOG_ITEM_ID,
        billing_catalog_items: {
          id: CATALOG_ITEM_ID,
          name_en: "General Consultation",
          name_ar: "استشارة عامة",
          category: "consultation",
          price: 150,
          description: null,
          is_active: true,
        },
      }),
    );

    const okRes = await createBooking({
      patient_id: PATIENT_ID,
      doctor_id: DOCTOR_ID,
      catalog_item_id: CATALOG_ITEM_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });
    expect("success" in okRes && okRes.success).toBe(true);
    if ("success" in okRes && okRes.success) {
      expect(okRes.data.catalogItem?.id).toBe(CATALOG_ITEM_ID);
      expect(okRes.data.catalogItem?.price).toBe(150);
    }
    expect(prismaMock.appointments.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          catalog_item_id: CATALOG_ITEM_ID,
        }),
      }),
    );

    // Reject inactive/missing catalog item
    prismaMock.billing_catalog_items.findFirst.mockResolvedValueOnce(null);
    const badRes = await createBooking({
      patient_id: PATIENT_ID,
      doctor_id: DOCTOR_ID,
      catalog_item_id: CATALOG_ITEM_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });
    expect(badRes).toEqual({
      error: "Selected service item is unavailable or not found in this clinic.",
    });

    // Patient role strips catalog_item_id
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.create.mockResolvedValueOnce(makeAppointmentRow());
    await createBooking({
      doctor_id: DOCTOR_ID,
      catalog_item_id: CATALOG_ITEM_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });
    expect(prismaMock.appointments.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          catalog_item_id: null,
        }),
      }),
    );
  });

  it("updates, clears, and protects catalog_item_id in updateBooking", async () => {
    // 1. Update to a new active catalog item
    prismaMock.appointments.findFirst.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: CATALOG_ITEM_ID }),
    );
    prismaMock.billing_catalog_items.findFirst.mockResolvedValueOnce({
      id: CATALOG_ITEM_ID_2,
    });
    prismaMock.appointments.update.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: CATALOG_ITEM_ID_2 }),
    );

    const updateRes = await updateBooking({
      id: BOOKING_ID,
      catalog_item_id: CATALOG_ITEM_ID_2,
    });
    expect("success" in updateRes && updateRes.success).toBe(true);
    expect(prismaMock.appointments.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { catalog_item_id: CATALOG_ITEM_ID_2 },
      }),
    );

    // 2. Reject switching to an inactive/unknown catalog item
    prismaMock.appointments.findFirst.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: CATALOG_ITEM_ID }),
    );
    prismaMock.billing_catalog_items.findFirst.mockResolvedValueOnce(null);

    const invalidRes = await updateBooking({
      id: BOOKING_ID,
      catalog_item_id: CATALOG_ITEM_ID_2,
    });
    expect(invalidRes).toEqual({
      error: "Selected service item is unavailable or not found in this clinic.",
    });

    // 3. Clear catalog_item_id to null without calling findFirst
    prismaMock.appointments.findFirst.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: CATALOG_ITEM_ID }),
    );
    prismaMock.appointments.update.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: null }),
    );

    const clearRes = await updateBooking({
      id: BOOKING_ID,
      catalog_item_id: null,
    });
    expect("success" in clearRes && clearRes.success).toBe(true);
    expect(prismaMock.appointments.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { catalog_item_id: null },
      }),
    );

    // 4. Editing notes alone with unchanged catalog_item_id does not re-validate
    prismaMock.appointments.findFirst.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: CATALOG_ITEM_ID }),
    );
    prismaMock.appointments.update.mockResolvedValueOnce(
      makeAppointmentRow({ catalog_item_id: CATALOG_ITEM_ID, notes: "Updated" }),
    );
    const notesOnlyRes = await updateBooking({
      id: BOOKING_ID,
      catalog_item_id: CATALOG_ITEM_ID,
      notes: "Updated",
    });
    expect("success" in notesOnlyRes && notesOnlyRes.success).toBe(true);
    expect(prismaMock.appointments.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { notes: "Updated" },
      }),
    );
  });

  it("locks completed appointments for a practicing owner in doctor scope (getBookingById, updateBooking, cancelBooking)", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({
        role: "owner",
        profileId: DOCTOR_ID,
        branchId: null,
        branchLocked: false,
      }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ status: "completed", doctor_id: DOCTOR_ID }),
    );

    const detail = await getBookingById(BOOKING_ID, { scope: "doctor" });
    expect(detail?.capabilities.canEditDetails).toBe(false);
    expect(detail?.capabilities.canOverrideTerminal).toBe(false);
    expect(detail?.capabilities.lockReason).toBe("completed");
    expect(prismaMock.appointments.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: BOOKING_ID,
          clinic_id: CLINIC_ID,
          doctor_id: DOCTOR_ID,
        }),
      }),
    );

    const editRes = await updateBooking({
      id: BOOKING_ID,
      notes: "Should be blocked",
      scope: "doctor",
    });
    expect(editRes).toEqual({ error: COMPLETED_APPOINTMENT_LOCKED_ERROR });

    const reopenRes = await updateBooking({
      id: BOOKING_ID,
      status: "scheduled",
      scope: "doctor",
    });
    expect(reopenRes).toEqual({
      error: COMPLETED_APPOINTMENT_LOCKED_ERROR,
    });

    const cancelRes = await cancelBooking(BOOKING_ID, { scope: "doctor" });
    expect(cancelRes).toEqual({ error: COMPLETED_APPOINTMENT_LOCKED_ERROR });
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("blocks standard doctor role from editing a completed appointment even without scope", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({
        role: "doctor",
        profileId: DOCTOR_ID,
        branchId: BRANCH_ID,
        branchLocked: true,
      }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ status: "completed", doctor_id: DOCTOR_ID }),
    );

    const res = await updateBooking({
      id: BOOKING_ID,
      notes: "Cannot edit completed",
    });

    expect(res).toEqual({ error: COMPLETED_APPOINTMENT_LOCKED_ERROR });
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("filters getBookings by custom from/to date range with desc ordering", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "admin", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findMany.mockResolvedValue([]);
    prismaMock.appointments.count.mockResolvedValue(0);
    prismaMock.appointments.groupBy.mockResolvedValue([]);

    await getBookings({
      range: "all",
      from: "2026-12-01",
      to: "2026-12-07",
    });

    expect(prismaMock.appointments.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_ID,
          deleted_at: null,
          appointment_date: {
            gte: new Date(2026, 11, 1, 0, 0, 0, 0),
            lte: new Date(2026, 11, 7, 23, 59, 59, 999),
          },
        }),
        orderBy: { appointment_date: "desc" },
      }),
    );
  });

  it("prevents staff without permissions and patients from escalating privileges via scope='doctor'", async () => {
    mockHasPermission.mockResolvedValue(false);
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ status: "scheduled" }),
    );

    const staffRes = await updateBooking({
      id: BOOKING_ID,
      notes: "Escalation attempt",
      scope: "doctor",
    });
    expect(staffRes).toEqual({ error: "This booking can no longer be modified." });

    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    prismaMock.appointments.findFirst.mockResolvedValue(
      makeAppointmentRow({ status: "checked_in" }),
    );

    const patientRes = await updateBooking({
      id: BOOKING_ID,
      notes: "Escalation attempt",
      scope: "doctor",
    });
    expect(patientRes).toEqual({
      error: "This booking can no longer be modified.",
    });
    expect(prismaMock.appointments.update).not.toHaveBeenCalled();
  });

  it("searchBookingPatients filters strictly to active non-deleted patients", async () => {
    prismaMock.patients.findMany.mockResolvedValue([]);

    await searchBookingPatients("Sara");

    expect(prismaMock.patients.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinic_id: CLINIC_ID,
          status: "active",
          deleted_at: null,
        }),
      }),
    );
  });

  it("rejects staff createBooking for archived, inactive, deceased, and soft-deleted patients", async () => {
    for (const [patientRow, expectedError] of [
      [
        { id: PATIENT_ID, status: "archived", deleted_at: null },
        "Cannot create an appointment for an archived patient.",
      ],
      [
        { id: PATIENT_ID, status: "inactive", deleted_at: null },
        "Only active patients can be booked for appointments.",
      ],
      [
        { id: PATIENT_ID, status: "deceased", deleted_at: null },
        "Only active patients can be booked for appointments.",
      ],
      [
        { id: PATIENT_ID, status: "active", deleted_at: new Date() },
        "Selected patient was not found in this clinic.",
      ],
    ] as const) {
      prismaMock.patients.findFirst.mockResolvedValueOnce(patientRow);
      const res = await createBooking({
        patient_id: PATIENT_ID,
        doctor_id: DOCTOR_ID,
        appointment_date: FUTURE_DATE.toISOString(),
      });
      expect(res).toEqual({ error: expectedError });
    }
    expect(prismaMock.appointments.create).not.toHaveBeenCalled();
  });

  it("blocks patient self-booking and disables canCreate in getBookingContext when patient is archived or inactive", async () => {
    mockRequireTenant.mockResolvedValue(
      makeTenant({ role: "patient", branchId: null, branchLocked: false }),
    );
    mockRequirePatient.mockResolvedValue({
      tenant: makeTenant({ role: "patient", branchId: null, branchLocked: false }),
      patient: { id: PATIENT_ID, status: "archived", deleted_at: null } as never,
    });

    const ctx = await getBookingContext();
    expect(ctx.canCreate).toBe(false);

    const archivedRes = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });
    expect(archivedRes).toEqual({
      error: "Cannot create an appointment for an archived patient.",
    });

    mockRequirePatient.mockResolvedValue({
      tenant: makeTenant({ role: "patient", branchId: null, branchLocked: false }),
      patient: { id: PATIENT_ID, status: "inactive", deleted_at: null } as never,
    });
    const inactiveRes = await createBooking({
      doctor_id: DOCTOR_ID,
      appointment_date: FUTURE_DATE.toISOString(),
    });
    expect(inactiveRes).toEqual({
      error: "Only active patients can be booked for appointments.",
    });
    expect(prismaMock.appointments.create).not.toHaveBeenCalled();
  });
});
