import { z } from "zod";
import type { patients } from "@prisma/client";
import { optionalPhoneSchema, requiredPhoneSchema } from "@/lib/phone";

export const patientGenderEnum = z.enum(["male", "female", "other"]);
export type PatientGender = z.infer<typeof patientGenderEnum>;

export const patientBloodTypeEnum = z.enum([
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
  "unknown",
]);
export type PatientBloodType = z.infer<typeof patientBloodTypeEnum>;

export const patientContactMethodEnum = z.enum([
  "phone",
  "whatsapp",
  "email",
  "sms",
]);
export type PatientContactMethod = z.infer<typeof patientContactMethodEnum>;

export const patientStatusEnum = z.enum([
  "active",
  "inactive",
  "archived",
  "deceased",
]);
export type PatientStatus = z.infer<typeof patientStatusEnum>;

export interface PatientValidationMessages {
  firstNameRequired: string;
  lastNameRequired: string;
  emailInvalid: string;
  phoneInvalid: string;
}

const optionalTrimmedString = () => z.string().trim().optional().or(z.literal(""));

/**
 * Build the patient creation Zod schema with optional localized messages.
 * Shared between client forms (`CreatePatientDialog`) and server validation
 * (`createPatient`).
 */
export function buildPatientFormSchema(
  messages?: Partial<PatientValidationMessages>,
) {
  return z.object({
    first_name: z
      .string()
      .trim()
      .min(1, messages?.firstNameRequired ?? "First name is required"),
    last_name: z
      .string()
      .trim()
      .min(1, messages?.lastNameRequired ?? "Last name is required"),
    email: z
      .string()
      .trim()
      .email(messages?.emailInvalid ?? "Please enter a valid email address")
      .optional()
      .or(z.literal("")),
    phone: optionalPhoneSchema(messages?.phoneInvalid),
    gender: patientGenderEnum.optional(),
    date_of_birth: z.string().optional(),
    address: z.string().trim().optional(),
    // Extended Phase 1 identity fields
    middle_name: optionalTrimmedString(),
    preferred_name: optionalTrimmedString(),
    national_id: optionalTrimmedString(),
    nationality: optionalTrimmedString(),
    marital_status: optionalTrimmedString(),
    occupation: optionalTrimmedString(),
    blood_type: patientBloodTypeEnum.optional(),
    // Extended contact fields
    secondary_phone: optionalPhoneSchema(messages?.phoneInvalid),
    preferred_contact_method: patientContactMethodEnum.optional(),
    preferred_language: z.enum(["en", "ar"]).optional(),
    // Structured address fields
    country: optionalTrimmedString(),
    state_governorate: optionalTrimmedString(),
    city: optionalTrimmedString(),
    district: optionalTrimmedString(),
    street: optionalTrimmedString(),
    building_number: optionalTrimmedString(),
    apartment_unit: optionalTrimmedString(),
    postal_code: optionalTrimmedString(),
    address_notes: optionalTrimmedString(),
    // Emergency contact fields
    emergency_contact_name: optionalTrimmedString(),
    emergency_contact_relationship: optionalTrimmedString(),
    emergency_contact_phone: optionalPhoneSchema(messages?.phoneInvalid),
    emergency_contact_alt_phone: optionalPhoneSchema(messages?.phoneInvalid),
    emergency_contact_notes: optionalTrimmedString(),
    registration_source: optionalTrimmedString(),
  });
}

export const createPatientSchema = buildPatientFormSchema();

export type CreatePatientInput = z.infer<typeof createPatientSchema>;
export type PatientRecord = patients;

export type CreatePatientResult =
  | { success: true; patient: PatientRecord }
  | { error: string };

export const updatePatientSchema = buildPatientFormSchema()
  .partial()
  .extend({
    phone_verified: z.boolean().optional(),
    email_verified: z.boolean().optional(),
    deceased_at: z.string().nullable().optional(),
  });

export type UpdatePatientInput = z.infer<typeof updatePatientSchema>;

export const patientSearchFiltersSchema = z.object({
  search: z.string().trim().optional(),
  status: z
    .enum(["active", "inactive", "archived", "deceased", "all"])
    .optional(),
  branchId: z.string().uuid().optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

export type PatientSearchFilters = z.infer<typeof patientSearchFiltersSchema>;

export const patientAllergySchema = z.object({
  allergen: z.string().trim().min(1, "Allergen name is required"),
  allergy_type: z
    .enum(["drug", "food", "environmental", "biologic", "other"])
    .default("drug"),
  severity: z
    .enum(["mild", "moderate", "severe", "life_threatening"])
    .default("moderate"),
  reaction: optionalTrimmedString(),
  clinical_status: z.enum(["active", "inactive", "resolved"]).default("active"),
  onset_date: z.string().optional().or(z.literal("")),
  notes: optionalTrimmedString(),
});

export type PatientAllergyInput = z.infer<typeof patientAllergySchema>;

export const patientConditionSchema = z
  .object({
    code: optionalTrimmedString(),
    code_system: optionalTrimmedString(),
    name: z.string().trim().min(1, "Condition name is required"),
    category: z
      .enum([
        "chronic",
        "past_medical",
        "surgical",
        "family_history",
        "social_history",
        "other",
      ])
      .default("chronic"),
    clinical_status: z
      .enum([
        "active",
        "recurrence",
        "relapse",
        "inactive",
        "remission",
        "resolved",
      ])
      .default("active"),
    verification_status: z
      .enum([
        "unconfirmed",
        "provisional",
        "differential",
        "confirmed",
        "refuted",
      ])
      .default("confirmed"),
    severity: z.enum(["mild", "moderate", "severe"]).optional(),
    onset_date: z.string().optional().or(z.literal("")),
    resolved_date: z.string().optional().or(z.literal("")),
    notes: optionalTrimmedString(),
  })
  .refine(
    (d) => {
      if (!d.onset_date || !d.resolved_date) return true;
      return new Date(d.resolved_date) >= new Date(d.onset_date);
    },
    {
      path: ["resolved_date"],
      message: "Resolved date cannot be earlier than onset date",
    },
  );

export type PatientConditionInput = z.infer<typeof patientConditionSchema>;

export const patientGuardianSchema = z.object({
  full_name: z.string().trim().min(1, "Guardian full name is required"),
  relationship: z.string().trim().min(1, "Relationship is required"),
  phone: requiredPhoneSchema("Please enter a valid phone number"),
  alt_phone: optionalPhoneSchema("Please enter a valid phone number"),
  email: z
    .string()
    .trim()
    .email("Please enter a valid email address")
    .optional()
    .or(z.literal("")),
  national_id: optionalTrimmedString(),
  is_primary: z.boolean().default(false),
  is_emergency_contact: z.boolean().default(true),
  is_legal_guardian: z.boolean().default(true),
  address: optionalTrimmedString(),
  notes: optionalTrimmedString(),
});

export type PatientGuardianInput = z.infer<typeof patientGuardianSchema>;

export interface PatientAllergyRow {
  id: string;
  clinic_id: string;
  patient_id: string;
  allergen: string;
  allergy_type: string;
  severity: string;
  reaction: string | null;
  clinical_status: string;
  onset_date: string | null;
  notes: string | null;
  created_at: string;
}

export interface PatientConditionRow {
  id: string;
  clinic_id: string;
  patient_id: string;
  code: string | null;
  code_system: string | null;
  name: string;
  category: string;
  clinical_status: string;
  verification_status: string;
  severity: string | null;
  onset_date: string | null;
  resolved_date: string | null;
  notes: string | null;
  created_at: string;
}

export interface PatientGuardianRow {
  id: string;
  clinic_id: string;
  patient_id: string;
  full_name: string;
  relationship: string;
  phone: string;
  alt_phone: string | null;
  email: string | null;
  national_id: string | null;
  is_primary: boolean;
  is_emergency_contact: boolean;
  is_legal_guardian: boolean;
  address: string | null;
  notes: string | null;
  created_at: string;
}

export interface PatientRow {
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
  date_of_birth: Date | string | null;
  national_id?: string | null;
  nationality?: string | null;
  marital_status?: string | null;
  occupation?: string | null;
  blood_type?: string | null;
  preferred_contact_method?: string | null;
  preferred_language?: string | null;
  phone_verified?: boolean;
  email_verified?: boolean;
  address?: string | null;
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
  archived_at?: Date | string | null;
  deceased_at?: Date | string | null;
  created_at: Date | string;
  profile_id: string | null;
}

export interface PatientSearchResult {
  items: PatientRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PatientOverviewPermissions {
  canViewSensitive: boolean;
  canViewIdentifiers: boolean;
  canUpdate: boolean;
  canArchive: boolean;
  canRestore: boolean;
  canManageAllergies: boolean;
  canManageConditions: boolean;
  canManageGuardians: boolean;
  canManageContacts: boolean;
}

export interface PatientAuditEntry {
  id: string;
  action: string;
  actor_email: string | null;
  created_at: string;
  new_values: unknown;
}

export interface PatientOverview {
  patient: PatientRow;
  portal: {
    hasAccount: boolean;
    email: string | null;
    status: string | null;
    lastSignInAt: string | null;
  };
  counts: {
    appointments: number;
    encounters: number;
  };
  recentAppointments: Array<{
    id: string;
    appointment_date: string;
    status: string;
    notes: string | null;
    doctorName: string | null;
  }>;
  recentEncounters: Array<{
    id: string;
    encounter_date: string;
    encounter_type: string | null;
    diagnosis: string | null;
    notes: string | null;
    doctorName: string | null;
  }>;
  allergies?: PatientAllergyRow[];
  conditions?: PatientConditionRow[];
  guardians?: PatientGuardianRow[];
  auditLogs?: PatientAuditEntry[];
  permissions?: PatientOverviewPermissions;
}

export interface SetPatientPasswordValidationMessages {
  minLength: string;
  maxLength: string;
  complexity: string;
  confirmRequired: string;
  mismatch: string;
}

export function buildSetPatientPasswordSchema(
  messages?: Partial<SetPatientPasswordValidationMessages>,
) {
  return z
    .object({
      password: z
        .string()
        .min(8, messages?.minLength ?? "Password must be at least 8 characters")
        .max(72, messages?.maxLength ?? "Password must be at most 72 characters")
        .refine(
          (v) => /[A-Za-z]/.test(v) && /\d/.test(v),
          messages?.complexity ??
            "Password must contain at least one letter and one number",
        ),
      confirm: z
        .string()
        .min(1, messages?.confirmRequired ?? "Please confirm the password"),
    })
    .refine((d) => d.password === d.confirm, {
      path: ["confirm"],
      message: messages?.mismatch ?? "Passwords do not match",
    });
}

export const setPatientPasswordSchema = buildSetPatientPasswordSchema();

export type SetPatientPasswordInput = z.infer<typeof setPatientPasswordSchema>;
