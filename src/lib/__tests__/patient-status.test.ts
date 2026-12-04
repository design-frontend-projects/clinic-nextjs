import { describe, expect, it } from "vitest";
import {
  ACTIVE_PATIENT_WHERE,
  NON_ARCHIVED_PATIENT_WHERE,
  getAppointmentPatientStatusError,
  getInvoicePatientStatusError,
  isPatientEligibleForAppointment,
  isPatientEligibleForInvoice,
} from "@/lib/patient-status";

describe("patient-status rules", () => {
  it("exports expected Prisma filter constants", () => {
    expect(ACTIVE_PATIENT_WHERE).toEqual({
      status: "active",
      deleted_at: null,
    });
    expect(NON_ARCHIVED_PATIENT_WHERE).toEqual({
      status: { not: "archived" },
      deleted_at: null,
    });
  });

  describe("appointment eligibility", () => {
    it("allows active non-deleted patients (and null/undefined status defaulting to active)", () => {
      expect(isPatientEligibleForAppointment({ status: "active", deleted_at: null })).toBe(true);
      expect(isPatientEligibleForAppointment({ status: null, deleted_at: null })).toBe(true);
      expect(isPatientEligibleForAppointment({})).toBe(true);
      expect(getAppointmentPatientStatusError({ status: "active", deleted_at: null })).toBeNull();
      expect(getAppointmentPatientStatusError({})).toBeNull();
    });

    it("rejects archived, inactive, deceased, and soft-deleted patients", () => {
      expect(isPatientEligibleForAppointment({ status: "archived", deleted_at: null })).toBe(false);
      expect(isPatientEligibleForAppointment({ status: "inactive", deleted_at: null })).toBe(false);
      expect(isPatientEligibleForAppointment({ status: "deceased", deleted_at: null })).toBe(false);
      expect(isPatientEligibleForAppointment({ status: "active", deleted_at: new Date() })).toBe(false);

      expect(getAppointmentPatientStatusError({ status: "archived", deleted_at: null })).toBe(
        "Cannot create an appointment for an archived patient.",
      );
      expect(getAppointmentPatientStatusError({ status: "inactive", deleted_at: null })).toBe(
        "Only active patients can be booked for appointments.",
      );
      expect(getAppointmentPatientStatusError({ status: "deceased", deleted_at: null })).toBe(
        "Only active patients can be booked for appointments.",
      );
      expect(getAppointmentPatientStatusError({ status: "active", deleted_at: new Date() })).toBe(
        "Selected patient was not found in this clinic.",
      );
    });
  });

  describe("invoice eligibility", () => {
    it("allows active, inactive, and deceased non-deleted patients", () => {
      expect(isPatientEligibleForInvoice({ status: "active", deleted_at: null })).toBe(true);
      expect(isPatientEligibleForInvoice({ status: "inactive", deleted_at: null })).toBe(true);
      expect(isPatientEligibleForInvoice({ status: "deceased", deleted_at: null })).toBe(true);
      expect(isPatientEligibleForInvoice({})).toBe(true);

      expect(getInvoicePatientStatusError({ status: "active", deleted_at: null })).toBeNull();
      expect(getInvoicePatientStatusError({ status: "inactive", deleted_at: null })).toBeNull();
      expect(getInvoicePatientStatusError({ status: "deceased", deleted_at: null })).toBeNull();
    });

    it("rejects archived and soft-deleted patients", () => {
      expect(isPatientEligibleForInvoice({ status: "archived", deleted_at: null })).toBe(false);
      expect(isPatientEligibleForInvoice({ status: "active", deleted_at: new Date() })).toBe(false);

      expect(getInvoicePatientStatusError({ status: "archived", deleted_at: null })).toBe(
        "Cannot create an invoice for an archived patient.",
      );
      expect(getInvoicePatientStatusError({ status: "active", deleted_at: new Date() })).toBe(
        "Patient not found.",
      );
    });
  });
});
