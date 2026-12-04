export interface PatientStatusSubject {
  status?: string | null;
  deleted_at?: Date | string | null;
}

export const ACTIVE_PATIENT_WHERE = {
  status: "active",
  deleted_at: null,
} as const;

export const NON_ARCHIVED_PATIENT_WHERE = {
  status: { not: "archived" },
  deleted_at: null,
} as const;

/**
 * Only active, non-deleted patients may be searched or booked for appointments.
 */
export function isPatientEligibleForAppointment(
  patient: PatientStatusSubject,
): boolean {
  return patient.deleted_at == null && (patient.status ?? "active") === "active";
}

/**
 * Non-deleted, non-archived patients (active, inactive, or deceased) may be
 * searched or billed on invoices so outstanding balances can still be settled.
 */
export function isPatientEligibleForInvoice(
  patient: PatientStatusSubject,
): boolean {
  return (
    patient.deleted_at == null && (patient.status ?? "active") !== "archived"
  );
}

/**
 * Return a user-facing error message if the patient cannot be booked for an
 * appointment, or `null` when eligible.
 */
export function getAppointmentPatientStatusError(
  patient: PatientStatusSubject,
): string | null {
  if (patient.deleted_at != null) {
    return "Selected patient was not found in this clinic.";
  }
  const status = patient.status ?? "active";
  if (status === "archived") {
    return "Cannot create an appointment for an archived patient.";
  }
  if (status !== "active") {
    return "Only active patients can be booked for appointments.";
  }
  return null;
}

/**
 * Return a user-facing error message if the patient cannot have a new invoice
 * created for them, or `null` when eligible.
 */
export function getInvoicePatientStatusError(
  patient: PatientStatusSubject,
): string | null {
  if (patient.deleted_at != null) {
    return "Patient not found.";
  }
  if ((patient.status ?? "active") === "archived") {
    return "Cannot create an invoice for an archived patient.";
  }
  return null;
}
