import type { PoolClient } from "pg";
import {
  assertValidTenantSchemaName,
  quotePgIdent,
} from "@/lib/db/schema-guard";
import {
  getTenantMigrations,
  renderTenantMigrationSql,
} from "@/lib/provisioning/migration-manifest";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertValidUuid(value: string, label: string): string {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw new Error(`Invalid UUID for ${label}: "${String(value)}"`);
  }
  return value.toLowerCase();
}

function sqlUuidLiteral(id: string): string {
  return `'${assertValidUuid(id, "uuid")}'::uuid`;
}

function sqlUuidArrayLiteral(ids: readonly string[]): string {
  if (ids.length === 0) {
    return "ARRAY[]::uuid[]";
  }
  return `ARRAY[${ids.map((id) => sqlUuidLiteral(id)).join(", ")}]`;
}

export interface TableCopySpec {
  readonly table: string;
  readonly optionalInPublic?: boolean;
  readonly buildInsertSql: (schemaIdent: string, ctx: CopyFilterContext) => string;
  readonly buildPublicCountSql: (ctx: CopyFilterContext) => string;
}

export interface CopyFilterContext {
  readonly clinicIdsArraySql: string;
  readonly ownerAuthLiteralSql: string;
  readonly schemaIdent: string;
}

function simpleTableCountSql(table: string, whereSql: string): string {
  return `SELECT count(*)::bigint AS cnt FROM public."${table}" WHERE ${whereSql}`;
}

export const TENANT_COPY_TABLE_PLAN: readonly TableCopySpec[] = [
  {
    table: "clinics",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."clinics" (
        "id", "name", "registration_number", "email", "phone", "subscription_plan",
        "status", "request_ref", "activated_at", "reviewed_by", "reviewed_at",
        "rejection_reason", "created_at", "updated_at", "is_primary", "auth_user_id",
        "onboarding_completed_at", "have_pharmacy", "have_lab", "have_radio_center", "specialty_id"
      )
      SELECT
        c."id", c."name", c."registration_number", c."email", c."phone", c."subscription_plan",
        c."status"::TEXT::${s}."ClinicStatus", c."request_ref", c."activated_at", c."reviewed_by", c."reviewed_at",
        c."rejection_reason", c."created_at", c."updated_at", c."is_primary", c."auth_user_id",
        c."onboarding_completed_at", c."have_pharmacy", c."have_lab", c."have_radio_center", c."specialty_id"
      FROM public."clinics" c
      WHERE c."id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("clinics", `"id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "branches",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."branches" ("id", "owner_id", "clinic_id", "name", "address", "phone", "status", "created_at")
      SELECT
        b."id", b."owner_id", b."clinic_id", b."name", b."address", b."phone",
        b."status"::TEXT::${s}."BranchStatus", b."created_at"
      FROM public."branches" b
      WHERE b."owner_id" = ${ctx.ownerAuthLiteralSql}
         OR b."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         OR EXISTS (
           SELECT 1 FROM public."clinic_branches" cb
           WHERE cb."branch_id" = b."id" AND cb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         )
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."branches" b
      WHERE b."owner_id" = ${ctx.ownerAuthLiteralSql}
         OR b."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         OR EXISTS (
           SELECT 1 FROM public."clinic_branches" cb
           WHERE cb."branch_id" = b."id" AND cb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         )`,
  },
  {
    table: "clinic_branches",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."clinic_branches" ("id", "clinic_id", "branch_id", "is_primary", "created_at")
      SELECT cb."id", cb."clinic_id", cb."branch_id", cb."is_primary", cb."created_at"
      FROM public."clinic_branches" cb
      WHERE cb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("clinic_branches", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "profiles",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."profiles" (
        "id", "full_name", "email", "phone", "specialty", "status", "created_at",
        "is_profile_completed", "address", "auth_user_id", "tenant_id", "role",
        "is_owner", "clinic_id", "branch_id", "available_from", "available_to",
        "slot_duration_minutes", "available_days"
      )
      SELECT
        p."id", p."full_name", p."email", p."phone", p."specialty",
        p."status"::TEXT::${s}."UserStatus", p."created_at",
        p."is_profile_completed", p."address", p."auth_user_id", p."tenant_id",
        p."role"::TEXT::${s}."ProfileRole",
        p."is_owner", p."clinic_id", p."branch_id", p."available_from", p."available_to",
        p."slot_duration_minutes", p."available_days"
      FROM public."profiles" p
      WHERE p."tenant_id" = ANY(${ctx.clinicIdsArraySql})
         OR p."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         OR p."auth_user_id" = ${ctx.ownerAuthLiteralSql}
         OR EXISTS (
           SELECT 1 FROM public."profile_branches" pb
           WHERE pb."profile_id" = p."id" AND pb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         )
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."profiles" p
      WHERE p."tenant_id" = ANY(${ctx.clinicIdsArraySql})
         OR p."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         OR p."auth_user_id" = ${ctx.ownerAuthLiteralSql}
         OR EXISTS (
           SELECT 1 FROM public."profile_branches" pb
           WHERE pb."profile_id" = p."id" AND pb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
         )`,
  },
  {
    table: "profile_branches",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."profile_branches" ("id", "profile_id", "clinic_id", "branch_id", "is_primary", "created_at")
      SELECT pb."id", pb."profile_id", pb."clinic_id", pb."branch_id", pb."is_primary", pb."created_at"
      FROM public."profile_branches" pb
      WHERE pb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("profile_branches", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "doctor_specialties",
    buildInsertSql: (s) => `
      INSERT INTO ${s}."doctor_specialties" ("id", "profile_id", "specialty_id", "created_at")
      SELECT ds."id", ds."profile_id", ds."specialty_id", ds."created_at"
      FROM public."doctor_specialties" ds
      WHERE EXISTS (SELECT 1 FROM ${s}."profiles" p WHERE p."id" = ds."profile_id")
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."doctor_specialties" ds
      WHERE EXISTS (SELECT 1 FROM ${ctx.schemaIdent}."profiles" p WHERE p."id" = ds."profile_id")`,
  },
  {
    table: "document_sequences",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."document_sequences" (
        "id", "tenant_id", "document_type", "prefix", "padding", "reset_period",
        "period_key", "include_period", "current_value", "is_active",
        "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        d."id", d."tenant_id", d."document_type", d."prefix", d."padding", d."reset_period",
        d."period_key", d."include_period", d."current_value", d."is_active",
        d."created_at", d."updated_at", d."deleted_at", d."created_by", d."updated_by"
      FROM public."document_sequences" d
      WHERE d."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("document_sequences", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "patients",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."patients" (
        "id", "clinic_id", "branch_id", "patient_number", "first_name", "middle_name",
        "last_name", "preferred_name", "gender", "date_of_birth", "national_id",
        "nationality", "marital_status", "occupation", "blood_type", "phone",
        "secondary_phone", "email", "address", "preferred_contact_method",
        "preferred_language", "phone_verified", "email_verified", "country",
        "state_governorate", "city", "district", "street", "building_number",
        "apartment_unit", "postal_code", "address_notes", "emergency_contact_name",
        "emergency_contact_relationship", "emergency_contact_phone",
        "emergency_contact_alt_phone", "emergency_contact_notes", "status",
        "registration_source", "registered_by", "registered_at", "archived_at",
        "archived_by", "deceased_at", "created_at", "profile_id", "deleted_at", "updated_at"
      )
      SELECT
        pt."id", pt."clinic_id", pt."branch_id", pt."patient_number", pt."first_name", pt."middle_name",
        pt."last_name", pt."preferred_name", pt."gender"::TEXT::${s}."Gender", pt."date_of_birth", pt."national_id",
        pt."nationality", pt."marital_status", pt."occupation", pt."blood_type", pt."phone",
        pt."secondary_phone", pt."email", pt."address", pt."preferred_contact_method",
        pt."preferred_language", pt."phone_verified", pt."email_verified", pt."country",
        pt."state_governorate", pt."city", pt."district", pt."street", pt."building_number",
        pt."apartment_unit", pt."postal_code", pt."address_notes", pt."emergency_contact_name",
        pt."emergency_contact_relationship", pt."emergency_contact_phone",
        pt."emergency_contact_alt_phone", pt."emergency_contact_notes", pt."status",
        pt."registration_source", pt."registered_by", pt."registered_at", pt."archived_at",
        pt."archived_by", pt."deceased_at", pt."created_at", pt."profile_id", pt."deleted_at", pt."updated_at"
      FROM public."patients" pt
      WHERE pt."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("patients", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "patient_allergies",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."patient_allergies" (
        "id", "clinic_id", "patient_id", "allergen", "allergy_type", "severity",
        "reaction", "clinical_status", "onset_date", "notes", "recorded_by",
        "created_at", "updated_at", "deleted_at"
      )
      SELECT
        a."id", a."clinic_id", a."patient_id", a."allergen", a."allergy_type", a."severity",
        a."reaction", a."clinical_status", a."onset_date", a."notes", a."recorded_by",
        a."created_at", a."updated_at", a."deleted_at"
      FROM public."patient_allergies" a
      WHERE a."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("patient_allergies", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "patient_conditions",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."patient_conditions" (
        "id", "clinic_id", "patient_id", "code", "code_system", "name", "category",
        "clinical_status", "verification_status", "severity", "onset_date",
        "resolved_date", "notes", "recorded_by", "created_at", "updated_at", "deleted_at"
      )
      SELECT
        c."id", c."clinic_id", c."patient_id", c."code", c."code_system", c."name", c."category",
        c."clinical_status", c."verification_status", c."severity", c."onset_date",
        c."resolved_date", c."notes", c."recorded_by", c."created_at", c."updated_at", c."deleted_at"
      FROM public."patient_conditions" c
      WHERE c."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("patient_conditions", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "patient_guardians",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."patient_guardians" (
        "id", "clinic_id", "patient_id", "full_name", "relationship", "phone",
        "alt_phone", "email", "national_id", "is_primary", "is_emergency_contact",
        "is_legal_guardian", "address", "notes", "recorded_by", "created_at", "updated_at", "deleted_at"
      )
      SELECT
        g."id", g."clinic_id", g."patient_id", g."full_name", g."relationship", g."phone",
        g."alt_phone", g."email", g."national_id", g."is_primary", g."is_emergency_contact",
        g."is_legal_guardian", g."address", g."notes", g."recorded_by", g."created_at", g."updated_at", g."deleted_at"
      FROM public."patient_guardians" g
      WHERE g."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("patient_guardians", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "billing_catalog_items",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."billing_catalog_items" (
        "id", "clinic_id", "name_en", "name_ar", "category", "price",
        "description", "is_active", "created_by", "created_at", "updated_at", "deleted_at"
      )
      SELECT
        b."id", b."clinic_id", b."name_en", b."name_ar",
        b."category"::TEXT::${s}."BillingItemCategory", b."price",
        b."description", b."is_active", b."created_by", b."created_at", b."updated_at", b."deleted_at"
      FROM public."billing_catalog_items" b
      WHERE b."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("billing_catalog_items", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "appointments",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."appointments" (
        "id", "clinic_id", "branch_id", "patient_id", "doctor_id", "catalog_item_id",
        "appointment_date", "status", "notes", "created_at", "deleted_at", "updated_at", "checked_in_at"
      )
      SELECT
        a."id", a."clinic_id", a."branch_id", a."patient_id", a."doctor_id", a."catalog_item_id",
        a."appointment_date", a."status"::TEXT::${s}."AppointmentStatus", a."notes",
        a."created_at", a."deleted_at", a."updated_at", a."checked_in_at"
      FROM public."appointments" a
      WHERE a."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("appointments", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "appointment_reviews",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."appointment_reviews" (
        "id", "appointment_id", "clinic_id", "patient_id", "doctor_id",
        "rating", "comment", "status", "approved_by", "approved_at", "created_at", "updated_at"
      )
      SELECT
        r."id", r."appointment_id", r."clinic_id", r."patient_id", r."doctor_id",
        r."rating", r."comment", r."status", r."approved_by", r."approved_at", r."created_at", r."updated_at"
      FROM public."appointment_reviews" r
      WHERE r."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("appointment_reviews", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "encounters",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."encounters" (
        "id", "clinic_id", "patient_id", "branch_id", "doctor_id",
        "encounter_type", "diagnosis", "encounter_date", "appointment_id",
        "notes", "deleted_at", "updated_at"
      )
      SELECT
        e."id", e."clinic_id", e."patient_id", e."branch_id", e."doctor_id",
        e."encounter_type", e."diagnosis", e."encounter_date", e."appointment_id",
        e."notes", e."deleted_at", e."updated_at"
      FROM public."encounters" e
      WHERE e."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("encounters", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "patient_body_charts",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."patient_body_charts" (
        "id", "clinic_id", "branch_id", "patient_id", "specialty_id", "diagram_key",
        "encounter_id", "appointment_id", "doctor_id", "version", "title",
        "overall_notes", "chart_data", "animated_svg", "share_with_patient",
        "created_at", "updated_at", "deleted_at"
      )
      SELECT
        bc."id", bc."clinic_id", bc."branch_id", bc."patient_id", bc."specialty_id", bc."diagram_key",
        bc."encounter_id", bc."appointment_id", bc."doctor_id", bc."version", bc."title",
        bc."overall_notes", bc."chart_data", bc."animated_svg", bc."share_with_patient",
        bc."created_at", bc."updated_at", bc."deleted_at"
      FROM public."patient_body_charts" bc
      WHERE bc."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("patient_body_charts", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "invoices",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."invoices" (
        "id", "clinic_id", "branch_id", "patient_id", "appointment_id", "created_by",
        "invoice_type", "total_amount", "status", "created_at", "deleted_at",
        "invoice_number", "updated_at"
      )
      SELECT
        i."id", i."clinic_id", i."branch_id", i."patient_id", i."appointment_id", i."created_by",
        i."invoice_type", i."total_amount", i."status"::TEXT::${s}."InvoiceStatus",
        i."created_at", i."deleted_at", i."invoice_number", i."updated_at"
      FROM public."invoices" i
      WHERE i."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("invoices", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "invoice_items",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."invoice_items" (
        "id", "invoice_id", "catalog_item_id", "category", "description",
        "quantity", "unit_price", "total_price", "clinic_id", "deleted_at", "updated_at"
      )
      SELECT
        it."id", it."invoice_id", it."catalog_item_id",
        it."category"::TEXT::${s}."BillingItemCategory", it."description",
        it."quantity", it."unit_price", it."total_price", it."clinic_id", it."deleted_at", it."updated_at"
      FROM public."invoice_items" it
      WHERE it."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("invoice_items", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "invoice_history",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."invoice_history" (
        "id", "clinic_id", "invoice_id", "action", "changed_by",
        "changed_by_name", "changed_by_role", "reason", "previous_data", "new_data", "created_at"
      )
      SELECT
        ih."id", ih."clinic_id", ih."invoice_id", ih."action", ih."changed_by",
        ih."changed_by_name", ih."changed_by_role", ih."reason", ih."previous_data", ih."new_data", ih."created_at"
      FROM public."invoice_history" ih
      WHERE ih."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("invoice_history", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "payments",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."payments" (
        "id", "invoice_id", "amount", "payment_method", "status",
        "paid_at", "clinic_id", "deleted_at", "updated_at"
      )
      SELECT
        pm."id", pm."invoice_id", pm."amount", pm."payment_method",
        pm."status"::TEXT::${s}."PaymentStatus",
        pm."paid_at", pm."clinic_id", pm."deleted_at", pm."updated_at"
      FROM public."payments" pm
      WHERE pm."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("payments", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "lab_orders",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."lab_orders" (
        "id", "clinic_id", "encounter_id", "patient_id", "branch_id", "doctor_id",
        "test_name", "external_lab_provider", "external_order_id", "status",
        "doctor_notes", "confirmed_at", "confirmed_by", "created_at",
        "deleted_at", "updated_at", "appointment_id"
      )
      SELECT
        lo."id", lo."clinic_id", lo."encounter_id", lo."patient_id", lo."branch_id", lo."doctor_id",
        lo."test_name", lo."external_lab_provider", lo."external_order_id", lo."status",
        lo."doctor_notes", lo."confirmed_at", lo."confirmed_by", lo."created_at",
        lo."deleted_at", lo."updated_at", lo."appointment_id"
      FROM public."lab_orders" lo
      WHERE lo."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("lab_orders", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "lab_results",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."lab_results" (
        "id", "lab_order_id", "result_data", "result_file_url", "received_at",
        "clinic_id", "deleted_at", "updated_at"
      )
      SELECT
        lr."id", lr."lab_order_id", lr."result_data", lr."result_file_url", lr."received_at",
        lr."clinic_id", lr."deleted_at", lr."updated_at"
      FROM public."lab_results" lr
      WHERE lr."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("lab_results", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "medical_records",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."medical_records" (
        "id", "clinic_id", "patient_id", "doctor_id", "diagnosis",
        "treatment", "notes", "created_at", "deleted_at", "updated_at"
      )
      SELECT
        mr."id", mr."clinic_id", mr."patient_id", mr."doctor_id", mr."diagnosis",
        mr."treatment", mr."notes", mr."created_at", mr."deleted_at", mr."updated_at"
      FROM public."medical_records" mr
      WHERE mr."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("medical_records", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "medical_files",
    buildInsertSql: (s) => `
      INSERT INTO ${s}."medical_files" (
        "id", "patient_id", "branch_id", "file_type", "file_url", "uploaded_by", "created_at"
      )
      SELECT
        mf."id", mf."patient_id", mf."branch_id", mf."file_type", mf."file_url", mf."uploaded_by", mf."created_at"
      FROM public."medical_files" mf
      WHERE EXISTS (SELECT 1 FROM ${s}."patients" p WHERE p."id" = mf."patient_id")
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."medical_files" mf
      WHERE EXISTS (SELECT 1 FROM ${ctx.schemaIdent}."patients" p WHERE p."id" = mf."patient_id")`,
  },
  {
    table: "file_storage",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."file_storage" (
        "id", "clinic_id", "patient_id", "related_table", "related_id", "file_url", "file_type", "created_at"
      )
      SELECT
        fs."id", fs."clinic_id", fs."patient_id", fs."related_table", fs."related_id",
        fs."file_url", fs."file_type", fs."created_at"
      FROM public."file_storage" fs
      WHERE fs."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("file_storage", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "medications",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."medications" (
        "id", "clinic_id", "fhir_resource_type", "code_system", "code", "generic_name",
        "brand_name", "category", "strength", "form", "route", "manufacturer", "barcode",
        "price", "default_dosage", "default_frequency", "default_duration",
        "default_quantity", "default_instructions", "is_active", "stopped_at",
        "stopped_by", "stop_reason", "created_by", "updated_by", "created_at", "updated_at"
      )
      SELECT
        m."id", m."clinic_id", m."fhir_resource_type", m."code_system", m."code", m."generic_name",
        m."brand_name", m."category", m."strength", m."form", m."route", m."manufacturer", m."barcode",
        m."price", m."default_dosage", m."default_frequency", m."default_duration",
        m."default_quantity", m."default_instructions", m."is_active", m."stopped_at",
        m."stopped_by", m."stop_reason", m."created_by", m."updated_by", m."created_at", m."updated_at"
      FROM public."medications" m
      WHERE m."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("medications", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "suppliers",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."suppliers" ("id", "clinic_id", "name", "contact_person", "phone", "email", "address", "created_at")
      SELECT sp."id", sp."clinic_id", sp."name", sp."contact_person", sp."phone", sp."email", sp."address", sp."created_at"
      FROM public."suppliers" sp
      WHERE sp."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("suppliers", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "medication_batches",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."medication_batches" (
        "id", "clinic_id", "branch_id", "medication_id", "batch_number", "expiry_date",
        "purchase_price", "selling_price", "quantity_received", "quantity_remaining",
        "supplier_id", "received_at"
      )
      SELECT
        mb."id", mb."clinic_id", mb."branch_id", mb."medication_id", mb."batch_number", mb."expiry_date",
        mb."purchase_price", mb."selling_price", mb."quantity_received", mb."quantity_remaining",
        mb."supplier_id", mb."received_at"
      FROM public."medication_batches" mb
      WHERE mb."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("medication_batches", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "pharmacy_inventory",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."pharmacy_inventory" (
        "id", "clinic_id", "branch_id", "medication_id", "quantity", "reorder_level", "is_active"
      )
      SELECT
        pi."id", pi."clinic_id", pi."branch_id", pi."medication_id", pi."quantity", pi."reorder_level", pi."is_active"
      FROM public."pharmacy_inventory" pi
      WHERE pi."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("pharmacy_inventory", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "pharmacy_sales",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."pharmacy_sales" (
        "id", "clinic_id", "branch_id", "patient_id", "invoice_id",
        "status", "total_amount", "payment_method", "created_by", "created_at"
      )
      SELECT
        ps."id", ps."clinic_id", ps."branch_id", ps."patient_id", ps."invoice_id",
        ps."status"::TEXT::${s}."PharmacySaleStatus", ps."total_amount", ps."payment_method", ps."created_by", ps."created_at"
      FROM public."pharmacy_sales" ps
      WHERE ps."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("pharmacy_sales", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "pharmacy_sale_items",
    buildInsertSql: (s) => `
      INSERT INTO ${s}."pharmacy_sale_items" (
        "id", "sale_id", "medication_batch_id", "quantity", "unit_price", "total_price"
      )
      SELECT psi."id", psi."sale_id", psi."medication_batch_id", psi."quantity", psi."unit_price", psi."total_price"
      FROM public."pharmacy_sale_items" psi
      WHERE EXISTS (SELECT 1 FROM ${s}."pharmacy_sales" ps WHERE ps."id" = psi."sale_id")
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."pharmacy_sale_items" psi
      WHERE EXISTS (SELECT 1 FROM ${ctx.schemaIdent}."pharmacy_sales" ps WHERE ps."id" = psi."sale_id")`,
  },
  {
    table: "prescriptions",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."prescriptions" (
        "id", "clinic_id", "branch_id", "patient_id", "doctor_id", "encounter_id",
        "diagnosis", "notes", "status", "issued_at", "created_at", "updated_at", "deleted_at"
      )
      SELECT
        pr."id", pr."clinic_id", pr."branch_id", pr."patient_id", pr."doctor_id", pr."encounter_id",
        pr."diagnosis", pr."notes", pr."status"::TEXT::${s}."PrescriptionStatus",
        pr."issued_at", pr."created_at", pr."updated_at", pr."deleted_at"
      FROM public."prescriptions" pr
      WHERE pr."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("prescriptions", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "prescription_items",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."prescription_items" (
        "id", "clinic_id", "prescription_id", "medication_id", "medication_name",
        "dosage", "frequency", "duration", "route", "quantity", "instructions", "updated_at", "deleted_at"
      )
      SELECT
        pi."id", pi."clinic_id", pi."prescription_id", pi."medication_id", pi."medication_name",
        pi."dosage", pi."frequency", pi."duration", pi."route", pi."quantity", pi."instructions", pi."updated_at", pi."deleted_at"
      FROM public."prescription_items" pi
      WHERE pi."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("prescription_items", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "prescription_dispenses",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."prescription_dispenses" (
        "id", "clinic_id", "branch_id", "medical_record_id", "patient_id",
        "dispensed_by", "dispensed_at", "deleted_at", "updated_at"
      )
      SELECT
        pd."id", pd."clinic_id", pd."branch_id", pd."medical_record_id", pd."patient_id",
        pd."dispensed_by", pd."dispensed_at", pd."deleted_at", pd."updated_at"
      FROM public."prescription_dispenses" pd
      WHERE pd."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("prescription_dispenses", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "prescription_dispense_items",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."prescription_dispense_items" (
        "id", "dispense_id", "medication_batch_id", "quantity", "unit_price",
        "total_price", "clinic_id", "deleted_at", "updated_at"
      )
      SELECT
        pdi."id", pdi."dispense_id", pdi."medication_batch_id", pdi."quantity", pdi."unit_price",
        pdi."total_price", pdi."clinic_id", pdi."deleted_at", pdi."updated_at"
      FROM public."prescription_dispense_items" pdi
      WHERE pdi."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("prescription_dispense_items", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "purchase_orders",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."purchase_orders" (
        "id", "clinic_id", "branch_id", "supplier_id", "status", "total_amount",
        "ordered_at", "received_at", "created_at"
      )
      SELECT
        po."id", po."clinic_id", po."branch_id", po."supplier_id",
        po."status"::TEXT::${s}."PurchaseOrderStatus", po."total_amount",
        po."ordered_at", po."received_at", po."created_at"
      FROM public."purchase_orders" po
      WHERE po."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("purchase_orders", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "purchase_order_items",
    buildInsertSql: (s) => `
      INSERT INTO ${s}."purchase_order_items" (
        "id", "purchase_order_id", "medication_id", "quantity", "unit_price", "total_price"
      )
      SELECT poi."id", poi."purchase_order_id", poi."medication_id", poi."quantity", poi."unit_price", poi."total_price"
      FROM public."purchase_order_items" poi
      WHERE EXISTS (SELECT 1 FROM ${s}."purchase_orders" po WHERE po."id" = poi."purchase_order_id")
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."purchase_order_items" poi
      WHERE EXISTS (SELECT 1 FROM ${ctx.schemaIdent}."purchase_orders" po WHERE po."id" = poi."purchase_order_id")`,
  },
  {
    table: "stock_movements",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."stock_movements" (
        "id", "clinic_id", "branch_id", "medication_batch_id", "movement_type",
        "quantity", "reference_id", "notes", "created_by", "created_at"
      )
      SELECT
        sm."id", sm."clinic_id", sm."branch_id", sm."medication_batch_id",
        sm."movement_type"::TEXT::${s}."StockMovementType",
        sm."quantity", sm."reference_id", sm."notes", sm."created_by", sm."created_at"
      FROM public."stock_movements" sm
      WHERE sm."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("stock_movements", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "stock_transfers",
    buildInsertSql: (s) => `
      INSERT INTO ${s}."stock_transfers" (
        "id", "from_branch_id", "to_branch_id", "transfer_status", "initiated_by", "approved_by", "created_at", "completed_at"
      )
      SELECT
        st."id", st."from_branch_id", st."to_branch_id", st."transfer_status",
        st."initiated_by", st."approved_by", st."created_at", st."completed_at"
      FROM public."stock_transfers" st
      WHERE EXISTS (SELECT 1 FROM ${s}."branches" b WHERE b."id" = st."from_branch_id")
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."stock_transfers" st
      WHERE EXISTS (SELECT 1 FROM ${ctx.schemaIdent}."branches" b WHERE b."id" = st."from_branch_id")`,
  },
  {
    table: "stock_transfer_items",
    buildInsertSql: (s) => `
      INSERT INTO ${s}."stock_transfer_items" ("id", "transfer_id", "medication_id", "quantity")
      SELECT sti."id", sti."transfer_id", sti."medication_id", sti."quantity"
      FROM public."stock_transfer_items" sti
      WHERE EXISTS (SELECT 1 FROM ${s}."stock_transfers" st WHERE st."id" = sti."transfer_id")
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) => `
      SELECT count(*)::bigint AS cnt FROM public."stock_transfer_items" sti
      WHERE EXISTS (SELECT 1 FROM ${ctx.schemaIdent}."stock_transfers" st WHERE st."id" = sti."transfer_id")`,
  },
  {
    table: "insurance_providers",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."insurance_providers" (
        "id", "name", "contact_email", "contact_phone", "clinic_id", "covered_visits",
        "created_at", "deduction_type", "deduction_value",
        "consultation_deduction_type", "consultation_deduction_value",
        "lab_deduction_type", "lab_deduction_value",
        "pharmacy_deduction_type", "pharmacy_deduction_value",
        "deleted_at", "is_active", "updated_at"
      )
      SELECT
        ip."id", ip."name", ip."contact_email", ip."contact_phone", ip."clinic_id", ip."covered_visits",
        ip."created_at", ip."deduction_type"::TEXT::${s}."InsuranceDeductionType", ip."deduction_value",
        ip."consultation_deduction_type"::TEXT::${s}."InsuranceDeductionType", ip."consultation_deduction_value",
        ip."lab_deduction_type"::TEXT::${s}."InsuranceDeductionType", ip."lab_deduction_value",
        ip."pharmacy_deduction_type"::TEXT::${s}."InsuranceDeductionType", ip."pharmacy_deduction_value",
        ip."deleted_at", ip."is_active", ip."updated_at"
      FROM public."insurance_providers" ip
      WHERE ip."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("insurance_providers", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "patient_insurances",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."patient_insurances" (
        "id", "patient_id", "provider_id", "policy_number", "valid_from", "valid_to",
        "clinic_id", "created_at", "deleted_at", "is_active", "updated_at", "visits_used"
      )
      SELECT
        pi."id", pi."patient_id", pi."provider_id", pi."policy_number", pi."valid_from", pi."valid_to",
        pi."clinic_id", pi."created_at", pi."deleted_at", pi."is_active", pi."updated_at", pi."visits_used"
      FROM public."patient_insurances" pi
      WHERE pi."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("patient_insurances", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "insurance_claims",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."insurance_claims" (
        "id", "clinic_id", "patient_id", "encounter_id", "insurance_id",
        "invoice_id", "claim_amount", "approved_amount", "status", "submitted_at"
      )
      SELECT
        ic."id", ic."clinic_id", ic."patient_id", ic."encounter_id", ic."insurance_id",
        ic."invoice_id", ic."claim_amount", ic."approved_amount",
        ic."status"::TEXT::${s}."ClaimStatus", ic."submitted_at"
      FROM public."insurance_claims" ic
      WHERE ic."clinic_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("insurance_claims", `"clinic_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "notifications",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."notifications" (
        "id", "tenant_id", "group_id", "sender_id", "sender_role", "sender_name",
        "recipient_id", "recipient_role", "title", "body", "category", "priority",
        "deep_link", "status", "delivered_at", "read_at", "is_active",
        "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        n."id", n."tenant_id", n."group_id", n."sender_id", n."sender_role", n."sender_name",
        n."recipient_id", n."recipient_role", n."title", n."body", n."category", n."priority",
        n."deep_link", n."status", n."delivered_at", n."read_at", n."is_active",
        n."created_at", n."updated_at", n."deleted_at", n."created_by", n."updated_by"
      FROM public."notifications" n
      WHERE n."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("notifications", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "whatsapp_templates",
    optionalInPublic: true,
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."whatsapp_templates" (
        "id", "tenant_id", "key", "name", "body_en", "body_ar", "variables",
        "is_active", "created_at", "updated_at", "created_by"
      )
      SELECT
        wt."id", wt."tenant_id", wt."key", wt."name", wt."body_en", wt."body_ar", wt."variables",
        wt."is_active", wt."created_at", wt."updated_at", wt."created_by"
      FROM public."whatsapp_templates" wt
      WHERE wt."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("whatsapp_templates", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "whatsapp_messages",
    optionalInPublic: true,
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."whatsapp_messages" (
        "id", "tenant_id", "group_id", "sender_id", "sender_role", "recipient_kind",
        "recipient_id", "recipient_role", "to_phone", "body", "template_key",
        "status", "waha_message_id", "error", "created_at", "created_by"
      )
      SELECT
        wm."id", wm."tenant_id", wm."group_id", wm."sender_id", wm."sender_role", wm."recipient_kind",
        wm."recipient_id", wm."recipient_role", wm."to_phone", wm."body", wm."template_key",
        wm."status", wm."waha_message_id", wm."error", wm."created_at", wm."created_by"
      FROM public."whatsapp_messages" wm
      WHERE wm."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("whatsapp_messages", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "roles",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."roles" (
        "id", "name", "created_at", "created_by", "deleted_at", "description",
        "is_active", "is_system", "tenant_id", "updated_at", "updated_by"
      )
      SELECT
        r."id", r."name", r."created_at", r."created_by", r."deleted_at", r."description",
        r."is_active", r."is_system", r."tenant_id", r."updated_at", r."updated_by"
      FROM public."roles" r
      WHERE r."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("roles", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "tenant_roles",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."tenant_roles" (
        "id", "tenant_id", "role_id", "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        tr."id", tr."tenant_id", tr."role_id", tr."is_active", tr."created_at", tr."updated_at", tr."deleted_at", tr."created_by", tr."updated_by"
      FROM public."tenant_roles" tr
      WHERE tr."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("tenant_roles", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "role_hierarchy",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."role_hierarchy" (
        "id", "tenant_id", "parent_role_id", "child_role_id", "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        rh."id", rh."tenant_id", rh."parent_role_id", rh."child_role_id", rh."is_active", rh."created_at", rh."updated_at", rh."deleted_at", rh."created_by", rh."updated_by"
      FROM public."role_hierarchy" rh
      WHERE rh."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("role_hierarchy", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "role_permissions",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."role_permissions" (
        "id", "role_id", "permission_id", "created_at", "created_by", "deleted_at",
        "is_active", "is_deny", "tenant_id", "updated_at", "updated_by"
      )
      SELECT
        rp."id", rp."role_id", p_dst."id", rp."created_at", rp."created_by", rp."deleted_at",
        rp."is_active", rp."is_deny", rp."tenant_id", rp."updated_at", rp."updated_by"
      FROM public."role_permissions" rp
      JOIN public."permissions" p_src ON p_src."id" = rp."permission_id"
      JOIN ${s}."permissions" p_dst ON p_dst."name" = p_src."name"
      WHERE rp."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("role_permissions", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "user_roles",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."user_roles" (
        "id", "tenant_id", "profile_id", "role_id", "is_active", "created_at",
        "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        ur."id", ur."tenant_id", ur."profile_id", ur."role_id", ur."is_active", ur."created_at",
        ur."updated_at", ur."deleted_at", ur."created_by", ur."updated_by"
      FROM public."user_roles" ur
      WHERE ur."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("user_roles", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "user_permissions",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."user_permissions" (
        "id", "tenant_id", "profile_id", "permission_id", "is_deny", "expires_at",
        "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        up."id", up."tenant_id", up."profile_id", p_dst."id", up."is_deny", up."expires_at",
        up."is_active", up."created_at", up."updated_at", up."deleted_at", up."created_by", up."updated_by"
      FROM public."user_permissions" up
      JOIN public."permissions" p_src ON p_src."id" = up."permission_id"
      JOIN ${s}."permissions" p_dst ON p_dst."name" = p_src."name"
      WHERE up."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("user_permissions", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "tenant_permissions",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."tenant_permissions" (
        "id", "tenant_id", "permission_id", "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        tp."id", tp."tenant_id", p_dst."id", tp."is_active", tp."created_at", tp."updated_at", tp."deleted_at", tp."created_by", tp."updated_by"
      FROM public."tenant_permissions" tp
      JOIN public."permissions" p_src ON p_src."id" = tp."permission_id"
      JOIN ${s}."permissions" p_dst ON p_dst."name" = p_src."name"
      WHERE tp."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("tenant_permissions", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "role_groups",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."role_groups" (
        "id", "tenant_id", "name", "description", "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        rg."id", rg."tenant_id", rg."name", rg."description", rg."is_active", rg."created_at", rg."updated_at", rg."deleted_at", rg."created_by", rg."updated_by"
      FROM public."role_groups" rg
      WHERE rg."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("role_groups", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "role_group_roles",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."role_group_roles" (
        "id", "tenant_id", "role_group_id", "role_id", "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        rgr."id", rgr."tenant_id", rgr."role_group_id", rgr."role_id", rgr."is_active", rgr."created_at", rgr."updated_at", rgr."deleted_at", rgr."created_by", rgr."updated_by"
      FROM public."role_group_roles" rgr
      WHERE rgr."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("role_group_roles", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
  {
    table: "audit_logs",
    buildInsertSql: (s, ctx) => `
      INSERT INTO ${s}."audit_logs" (
        "id", "tenant_id", "action", "actor_id", "actor_email", "entity_type", "entity_id",
        "old_values", "new_values", "ip_address", "user_agent", "device",
        "is_active", "created_at", "updated_at", "deleted_at", "created_by", "updated_by"
      )
      SELECT
        al."id", al."tenant_id", al."action", al."actor_id", al."actor_email", al."entity_type", al."entity_id",
        al."old_values", al."new_values", al."ip_address", al."user_agent", al."device",
        al."is_active", al."created_at", al."updated_at", al."deleted_at", al."created_by", al."updated_by"
      FROM public."audit_logs" al
      WHERE al."tenant_id" = ANY(${ctx.clinicIdsArraySql})
      ON CONFLICT ("id") DO NOTHING;`,
    buildPublicCountSql: (ctx) =>
      simpleTableCountSql("audit_logs", `"tenant_id" = ANY(${ctx.clinicIdsArraySql})`),
  },
];

const TRIGGER_TOGGLES = [
  { table: "clinics", trigger: "trg_clinics_seed_default_rbac" },
  { table: "patients", trigger: "trg_patients_assign_number" },
  { table: "profiles", trigger: "trg_profiles_branch_clinic" },
  { table: "profile_branches", trigger: "trg_profile_branches_clinic" },
] as const;

export function buildCopyFilterContext(
  schemaName: string,
  clinicIds: readonly string[],
  ownerAuthUserId: string,
): CopyFilterContext {
  const validatedSchema = assertValidTenantSchemaName(schemaName);
  return {
    schemaIdent: quotePgIdent(validatedSchema),
    clinicIdsArraySql: sqlUuidArrayLiteral(clinicIds),
    ownerAuthLiteralSql: sqlUuidLiteral(ownerAuthUserId),
  };
}

/**
 * Build deterministic, non-destructive SQL statements to copy all operational
 * and RBAC data for a tenant organization from `public.*` into `schemaName`.
 */
export function buildTenantBackfillSql(
  schemaName: string,
  clinicIds: readonly string[],
  ownerAuthUserId: string,
  options: { includeOptionalPublicTables?: boolean } = {},
): string {
  const ctx = buildCopyFilterContext(schemaName, clinicIds, ownerAuthUserId);

  const disableTriggersSql = TRIGGER_TOGGLES.map(
    ({ table, trigger }) =>
      `ALTER TABLE ${ctx.schemaIdent}."${table}" DISABLE TRIGGER ${trigger};`,
  ).join("\n");

  const enableTriggersSql = TRIGGER_TOGGLES.map(
    ({ table, trigger }) =>
      `ALTER TABLE ${ctx.schemaIdent}."${table}" ENABLE TRIGGER ${trigger};`,
  ).join("\n");

  const insertsSql = TENANT_COPY_TABLE_PLAN.filter(
    (spec) => options.includeOptionalPublicTables || !spec.optionalInPublic,
  )
    .map((spec) => spec.buildInsertSql(ctx.schemaIdent, ctx))
    .join("\n");

  const configSeedSql = `
    INSERT INTO ${ctx.schemaIdent}."tenant_configuration" (
      "singleton_key", "clinic_profile", "branding", "default_branch_id",
      "currency", "timezone", "locale", "enabled_modules"
    )
    SELECT
      'default',
      jsonb_build_object(
        'name', c."name",
        'email', c."email",
        'phone', c."phone",
        'registration_number', c."registration_number"
      ),
      '{}'::jsonb,
      (SELECT cb."branch_id" FROM ${ctx.schemaIdent}."clinic_branches" cb WHERE cb."clinic_id" = c."id" ORDER BY cb."is_primary" DESC, cb."created_at" ASC LIMIT 1),
      'USD',
      'UTC',
      'en',
      jsonb_build_object(
        'pharmacy', COALESCE(c."have_pharmacy", FALSE),
        'lab', COALESCE(c."have_lab", FALSE),
        'radio_center', COALESCE(c."have_radio_center", FALSE)
      )
    FROM ${ctx.schemaIdent}."clinics" c
    ORDER BY c."is_primary" DESC NULLS LAST, c."created_at" ASC
    LIMIT 1
    ON CONFLICT ("singleton_key") DO NOTHING;`;

  return [
    disableTriggersSql,
    insertsSql,
    configSeedSql,
    enableTriggersSql,
  ].join("\n\n");
}

export interface TenantMigrationSummary {
  readonly tenantId: string;
  readonly tenantName: string;
  readonly schemaName: string;
  readonly clinicCount: number;
  readonly verifiedTables: number;
  readonly totalCopiedRows: number;
}

/**
 * Provision an isolated schema for an existing `clinic_core.tenants` row,
 * copy all operational & RBAC data from `public.*` preserving UUIDs/FKs,
 * verify 100% row-count parity, and mark provisioning completed.
 */
export async function migrateLegacyTenantFromPublic(
  client: PoolClient,
  tenantId: string,
): Promise<TenantMigrationSummary> {
  const safeTenantId = assertValidUuid(tenantId, "tenantId");

  const tenantRes = await client.query<{
    id: string;
    tenant_code: string;
    slug: string;
    tenant_name: string;
    schema_name: string | null;
    provisioning_status: string;
    owner_auth_user_id: string;
  }>(
    `SELECT t.id, t.tenant_code, t.slug, t.tenant_name, t.schema_name, t.provisioning_status,
            u.auth_user_id AS owner_auth_user_id
       FROM clinic_core."tenants" t
       JOIN clinic_core."users" u ON u.id = t.owner_user_id
      WHERE t.id = $1::uuid`,
    [safeTenantId],
  );

  const tenant = tenantRes.rows[0];
  if (!tenant) {
    throw new Error(`Tenant ${safeTenantId} not found in clinic_core.tenants`);
  }

  let schemaName = tenant.schema_name;
  if (!schemaName) {
    const genRes = await client.query<{ schema_name: string }>(
      `SELECT clinic_core.generate_tenant_schema_name($1, $2) AS schema_name`,
      [tenant.slug, tenant.tenant_code],
    );
    schemaName = assertValidTenantSchemaName(genRes.rows[0]?.schema_name);
    await client.query(
      `UPDATE clinic_core."tenants"
          SET "schema_name" = $2,
              "provisioning_status" = 'running'::clinic_core."TenantProvisioningStatus"
        WHERE "id" = $1::uuid`,
      [safeTenantId, schemaName],
    );
  } else {
    schemaName = assertValidTenantSchemaName(schemaName);
    await client.query(
      `UPDATE clinic_core."tenants"
          SET "provisioning_status" = 'running'::clinic_core."TenantProvisioningStatus"
        WHERE "id" = $1::uuid`,
      [safeTenantId],
    );
  }

  const schemaIdent = quotePgIdent(schemaName);

  try {
    const migrations = getTenantMigrations();
    for (const migration of migrations) {
      const renderedSql = renderTenantMigrationSql(migration, schemaName);
      const started = Date.now();
      await client.query("BEGIN");
      try {
        await client.query(renderedSql);
        const durationMs = Date.now() - started;
        await client.query(
          `INSERT INTO ${schemaIdent}."schema_migrations" ("version", "name", "checksum", "duration_ms")
           VALUES ($1, $2, $3, $4)
           ON CONFLICT ("version") DO UPDATE SET "checksum" = EXCLUDED."checksum", "duration_ms" = EXCLUDED."duration_ms"`,
          [migration.version, migration.name, migration.checksum, durationMs],
        );
        await client.query(
          `INSERT INTO clinic_core."tenant_applied_migrations" ("tenant_id", "schema_name", "version", "checksum", "status", "duration_ms")
           VALUES ($1::uuid, $2, $3, $4, 'applied'::clinic_core."TenantMigrationStatus", $5)
           ON CONFLICT ("tenant_id", "version") DO UPDATE SET "status" = 'applied'::clinic_core."TenantMigrationStatus", "checksum" = EXCLUDED."checksum", "error_message" = NULL`,
          [safeTenantId, schemaName, migration.version, migration.checksum, durationMs],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    const clinicRows = await client.query<{ id: string }>(
      `SELECT id FROM public."clinics" WHERE auth_user_id = $1::uuid OR id = $2::uuid`,
      [tenant.owner_auth_user_id, safeTenantId],
    );
    const clinicIds = clinicRows.rows.map((r) => r.id);
    if (clinicIds.length === 0) {
      throw new Error(`No public.clinics rows found for tenant ${safeTenantId}`);
    }

    const optRes = await client.query<{ wt: string | null; wm: string | null }>(
      `SELECT to_regclass('public."whatsapp_templates"')::text AS wt,
              to_regclass('public."whatsapp_messages"')::text AS wm`,
    );
    const hasOptionalWhatsapp = Boolean(optRes.rows[0]?.wt && optRes.rows[0]?.wm);

    const backfillSql = buildTenantBackfillSql(
      schemaName,
      clinicIds,
      tenant.owner_auth_user_id,
      { includeOptionalPublicTables: hasOptionalWhatsapp },
    );

    await client.query("BEGIN");
    try {
      await client.query(backfillSql);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }

    // Verify 100% row-count parity
    const ctx = buildCopyFilterContext(
      schemaName,
      clinicIds,
      tenant.owner_auth_user_id,
    );
    let totalCopiedRows = 0;
    let verifiedTables = 0;

    for (const spec of TENANT_COPY_TABLE_PLAN) {
      if (spec.optionalInPublic && !hasOptionalWhatsapp) continue;
      const pubRes = await client.query<{ cnt: string }>(
        spec.buildPublicCountSql(ctx),
      );
      const dstRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::bigint AS cnt FROM ${schemaIdent}."${spec.table}"`,
      );
      const pubCount = Number(pubRes.rows[0]?.cnt ?? 0);
      const dstCount = Number(dstRes.rows[0]?.cnt ?? 0);
      if (pubCount !== dstCount) {
        throw new Error(
          `Row-count parity mismatch on ${schemaName}.${spec.table}: public=${pubCount}, tenant=${dstCount}`,
        );
      }
      totalCopiedRows += dstCount;
      verifiedTables += 1;
    }

    const latestVersion = migrations[migrations.length - 1].version;
    await client.query(
      `UPDATE clinic_core."tenants"
          SET "provisioning_status" = 'completed'::clinic_core."TenantProvisioningStatus",
              "schema_version" = $2,
              "provisioned_at" = COALESCE("provisioned_at", CURRENT_TIMESTAMP)
        WHERE "id" = $1::uuid`,
      [safeTenantId, latestVersion],
    );

    await client.query(
      `INSERT INTO clinic_core."platform_audit_logs" ("tenant_id", "action", "entity_type", "entity_id", "new_values")
       VALUES ($1::uuid, 'LEGACY_TENANT_MIGRATED', 'tenants', $1::uuid, $2::jsonb)`,
      [
        safeTenantId,
        JSON.stringify({
          schema_name: schemaName,
          verified_tables: verifiedTables,
          total_copied_rows: totalCopiedRows,
        }),
      ],
    );

    return {
      tenantId: safeTenantId,
      tenantName: tenant.tenant_name,
      schemaName,
      clinicCount: clinicIds.length,
      verifiedTables,
      totalCopiedRows,
    };
  } catch (err) {
    await client
      .query(
        `UPDATE clinic_core."tenants"
            SET "provisioning_status" = 'failed'::clinic_core."TenantProvisioningStatus"
          WHERE "id" = $1::uuid`,
        [safeTenantId],
      )
      .catch(() => {});
    throw err;
  }
}
