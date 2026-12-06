import type { PoolClient } from "pg";
import {
  assertValidTenantSchemaName,
  quotePgIdent,
} from "@/lib/db/schema-guard";
import { planToLegacyTier } from "@/lib/subscription-provisioning";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): string {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw new Error(`Invalid UUID for ${label}: "${String(value)}"`);
  }
  return value.toLowerCase();
}

export interface TenantInitializationResult {
  readonly tenantId: string;
  readonly schemaName: string;
  readonly clinicId: string;
  readonly mainBranchId: string;
  readonly ownerProfileId: string;
  readonly ownerRoleId: string;
}

interface CoreTenantSeedRow {
  readonly tenant_id: string;
  readonly tenant_name: string;
  readonly owner_user_id: string;
  readonly contact_email: string | null;
  readonly contact_phone: string | null;
  readonly country_id: string | null;
  readonly country_iso2: string | null;
  readonly country_name: string | null;
  readonly country_default_timezone: string | null;
  readonly tenant_currency_code: string | null;
  readonly address: string | null;
  readonly business_info: unknown;
  readonly owner_auth_user_id: string;
  readonly owner_email: string;
  readonly owner_full_name: string | null;
  readonly owner_phone: string | null;
  readonly request_ref: string | null;
  readonly clinic_name: string | null;
  readonly registration_number: string | null;
  readonly specialty_id: string | null;
  readonly reviewed_by: string | null;
  readonly reviewed_at: Date | null;
  readonly subscription_status: string | null;
  readonly subscription_currency: string | null;
  readonly plan_name: string | null;
  readonly plan_price: string | number | null;
  readonly plan_currency: string | null;
  readonly plan_allowed_modules: unknown;
}

function asJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const val = record[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function extractEnabledModules(
  planAllowedModules: unknown,
  businessInfo: unknown,
): {
  readonly pharmacy: boolean;
  readonly lab: boolean;
  readonly radio_center: boolean;
  readonly modulesMap: Record<string, boolean>;
} {
  const info = asJsonRecord(businessInfo);
  const allowedList = Array.isArray(planAllowedModules)
    ? planAllowedModules.filter((v): v is string => typeof v === "string")
    : [];
  const allowedSet = new Set(allowedList.map((m) => m.toLowerCase()));

  const pharmacy =
    Boolean(info.have_pharmacy) || allowedSet.has("pharmacy");
  const lab = Boolean(info.have_lab) || allowedSet.has("lab");
  const radioCenter =
    Boolean(info.have_radio_center) || allowedSet.has("radio_center");

  const modulesMap: Record<string, boolean> = {
    pharmacy,
    lab,
    radio_center: radioCenter,
  };
  for (const modName of allowedSet) {
    if (modName) {
      modulesMap[modName] = true;
    }
  }

  return {
    pharmacy,
    lab,
    radio_center: radioCenter,
    modulesMap,
  };
}

/**
 * Idempotently initialize required operational records inside a newly migrated
 * tenant schema:
 *   1. Primary clinic (`clinics`)
 *   2. Main branch (`branches` + `clinic_branches`)
 *   3. Default `document_sequences` (`patient`, `booking`, `encounter`, `invoice`)
 *   4. Initial clinic owner profile (`profiles` + `profile_branches`)
 *   5. Default tenant RBAC roles + `Tenant Owner` role assignment (`user_roles`)
 *   6. Default `tenant_configuration` singleton (`singleton_key = 'default'`)
 *   7. Linked active membership (`clinic_core.tenant_memberships.tenant_profile_id`)
 */
export async function initializeTenantOperationalData(
  client: PoolClient,
  tenantId: string,
  schemaName: string,
): Promise<TenantInitializationResult> {
  const safeTenantId = assertUuid(tenantId, "tenantId");
  const validatedSchema = assertValidTenantSchemaName(schemaName);
  const schemaIdent = quotePgIdent(validatedSchema);

  const coreRes = await client.query<CoreTenantSeedRow>(
    `SELECT t."id" AS tenant_id,
            t."tenant_name",
            t."owner_user_id",
            t."contact_email",
            t."contact_phone",
            t."country_id",
            co."iso2" AS country_iso2,
            co."name" AS country_name,
            co."default_timezone" AS country_default_timezone,
            cur."code" AS tenant_currency_code,
            t."address",
            t."business_info",
            u."auth_user_id" AS owner_auth_user_id,
            u."email" AS owner_email,
            u."full_name" AS owner_full_name,
            u."phone" AS owner_phone,
            reg."request_ref",
            reg."clinic_name",
            reg."registration_number",
            reg."specialty_id",
            reg."reviewed_by",
            reg."reviewed_at",
            sub."status"::text AS subscription_status,
            sub."currency" AS subscription_currency,
            sp."name" AS plan_name,
            sp."price" AS plan_price,
            sp."currency" AS plan_currency,
            sp."allowed_modules" AS plan_allowed_modules
       FROM clinic_core."tenants" t
       JOIN clinic_core."users" u ON u."id" = t."owner_user_id"
  LEFT JOIN clinic_core."countries" co ON co."id" = t."country_id"
  LEFT JOIN clinic_core."currencies" cur ON cur."id" = t."default_currency_id"
  LEFT JOIN clinic_core."tenant_registrations" reg ON reg."tenant_id" = t."id"
  LEFT JOIN clinic_core."tenant_subscriptions" sub ON sub."tenant_id" = t."id"
  LEFT JOIN clinic_core."subscription_plans" sp ON sp."id" = sub."plan_id"
      WHERE t."id" = $1::uuid
      LIMIT 1`,
    [safeTenantId],
  );

  const row = coreRes.rows[0];
  if (!row) {
    throw new Error(
      `Cannot initialize tenant schema "${validatedSchema}": tenant ${safeTenantId} or its owner user was not found in clinic_core.`,
    );
  }

  const clinicStatus =
    row.subscription_status === "trial" ? "trial" : "active";
  const legacyTier = planToLegacyTier({
    name: row.plan_name ?? "free",
    price: row.plan_price ?? 0,
  });
  const modules = extractEnabledModules(
    row.plan_allowed_modules,
    row.business_info,
  );
  const infoRecord = asJsonRecord(row.business_info);
  const currency =
    row.tenant_currency_code ||
    row.subscription_currency ||
    row.plan_currency ||
    "USD";
  const timezone =
    readOptionalString(infoRecord, "timezone") ??
    row.country_default_timezone ??
    "UTC";
  const locale = readOptionalString(infoRecord, "locale") ?? "en";

  const primaryClinicName = row.clinic_name || row.tenant_name;
  const initialBranch = asJsonRecord(infoRecord.initial_branch);
  const branchName = readOptionalString(initialBranch, "name") ?? "Main Branch";
  const branchAddress =
    readOptionalString(initialBranch, "address") ?? row.address;
  const branchPhone =
    readOptionalString(initialBranch, "phone") ??
    row.contact_phone ??
    row.owner_phone;
  const doctorSpecialtyIds = Array.isArray(infoRecord.doctor_specialty_ids)
    ? infoRecord.doctor_specialty_ids.filter(
        (id): id is string => typeof id === "string" && UUID_REGEX.test(id),
      )
    : [];

  await client.query("BEGIN");
  try {
    // 1. Primary clinic row (deterministic id = tenant.id)
    const clinicRes = await client.query<{ id: string }>(
      `INSERT INTO ${schemaIdent}."clinics" (
         "id", "name", "registration_number", "email", "phone",
         "subscription_plan", "status", "request_ref", "activated_at",
         "reviewed_by", "reviewed_at", "is_primary", "auth_user_id",
         "onboarding_completed_at", "have_pharmacy", "have_lab",
         "have_radio_center", "specialty_id"
       )
       VALUES (
         $1::uuid, $2, $3, $4, $5,
         $6, $7::${schemaIdent}."ClinicStatus", $8, CURRENT_TIMESTAMP,
         $9::uuid, $10::timestamptz, TRUE, $11::uuid,
         CURRENT_TIMESTAMP, $12, $13, $14, $15::uuid
       )
       ON CONFLICT ("id") DO UPDATE SET
         "name" = EXCLUDED."name",
         "registration_number" = COALESCE(EXCLUDED."registration_number", ${schemaIdent}."clinics"."registration_number"),
         "email" = COALESCE(EXCLUDED."email", ${schemaIdent}."clinics"."email"),
         "phone" = COALESCE(EXCLUDED."phone", ${schemaIdent}."clinics"."phone"),
         "subscription_plan" = EXCLUDED."subscription_plan",
         "status" = EXCLUDED."status",
         "is_primary" = TRUE,
         "auth_user_id" = EXCLUDED."auth_user_id",
         "activated_at" = COALESCE(${schemaIdent}."clinics"."activated_at", CURRENT_TIMESTAMP),
         "onboarding_completed_at" = COALESCE(${schemaIdent}."clinics"."onboarding_completed_at", CURRENT_TIMESTAMP),
         "have_pharmacy" = EXCLUDED."have_pharmacy",
         "have_lab" = EXCLUDED."have_lab",
         "have_radio_center" = EXCLUDED."have_radio_center",
         "specialty_id" = COALESCE(EXCLUDED."specialty_id", ${schemaIdent}."clinics"."specialty_id")
       RETURNING "id"`,
      [
        safeTenantId,
        primaryClinicName,
        row.registration_number,
        row.contact_email ?? row.owner_email,
        row.contact_phone ?? row.owner_phone,
        legacyTier,
        clinicStatus,
        row.request_ref,
        row.reviewed_by,
        row.reviewed_at,
        row.owner_auth_user_id,
        modules.pharmacy,
        modules.lab,
        modules.radio_center,
        row.specialty_id,
      ],
    );
    const clinicId = clinicRes.rows[0].id;

    // 2. Main branch & primary clinic_branches link
    const existingPrimaryBranch = await client.query<{ branch_id: string }>(
      `SELECT "branch_id"
         FROM ${schemaIdent}."clinic_branches"
        WHERE "clinic_id" = $1::uuid
          AND "is_primary" = TRUE
        LIMIT 1`,
      [clinicId],
    );

    let mainBranchId = existingPrimaryBranch.rows[0]?.branch_id ?? null;
    if (!mainBranchId) {
      const existingOwnerBranch = await client.query<{ id: string }>(
        `SELECT "id"
           FROM ${schemaIdent}."branches"
          WHERE "owner_id" = $1::uuid
            AND lower(btrim("name")) = 'main branch'
          LIMIT 1`,
        [row.owner_auth_user_id],
      );

      if (existingOwnerBranch.rows[0]?.id) {
        mainBranchId = existingOwnerBranch.rows[0].id;
      } else {
        const branchRes = await client.query<{ id: string }>(
          `INSERT INTO ${schemaIdent}."branches" (
             "owner_id", "clinic_id", "name", "address", "phone", "status"
           )
           VALUES (
             $1::uuid, $2::uuid, $3, $4, $5,
             'active'::${schemaIdent}."BranchStatus"
           )
           RETURNING "id"`,
          [
            row.owner_auth_user_id,
            clinicId,
            branchName,
            branchAddress,
            branchPhone,
          ],
        );
        mainBranchId = branchRes.rows[0].id;
      }

      await client.query(
        `INSERT INTO ${schemaIdent}."clinic_branches" ("clinic_id", "branch_id", "is_primary")
         VALUES ($1::uuid, $2::uuid, TRUE)
         ON CONFLICT ("clinic_id", "branch_id") DO UPDATE SET "is_primary" = TRUE`,
        [clinicId, mainBranchId],
      );
    }

    // 3. Default document sequences
    const currentUtcYear = String(new Date().getUTCFullYear());
    const defaultSequences = [
      {
        documentType: "patient",
        prefix: "PT-",
        padding: 5,
        resetPeriod: "never",
        periodKey: "",
        includePeriod: false,
      },
      {
        documentType: "booking",
        prefix: "BK-",
        padding: 5,
        resetPeriod: "yearly",
        periodKey: currentUtcYear,
        includePeriod: true,
      },
      {
        documentType: "encounter",
        prefix: "ENC-",
        padding: 5,
        resetPeriod: "yearly",
        periodKey: currentUtcYear,
        includePeriod: true,
      },
      {
        documentType: "invoice",
        prefix: "INV-",
        padding: 5,
        resetPeriod: "never",
        periodKey: "",
        includePeriod: false,
      },
    ] as const;

    for (const seq of defaultSequences) {
      await client.query(
        `INSERT INTO ${schemaIdent}."document_sequences" (
           "tenant_id", "document_type", "prefix", "padding",
           "reset_period", "period_key", "include_period", "current_value", "is_active"
         )
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, 0, TRUE)
         ON CONFLICT ("tenant_id", "document_type", "period_key") DO NOTHING`,
        [
          clinicId,
          seq.documentType,
          seq.prefix,
          seq.padding,
          seq.resetPeriod,
          seq.periodKey,
          seq.includePeriod,
        ],
      );
    }

    // 4. Owner profile & branch link
    const ownerProfileRes = await client.query<{ id: string }>(
      `INSERT INTO ${schemaIdent}."profiles" (
         "full_name", "email", "phone", "status", "is_profile_completed",
         "auth_user_id", "tenant_id", "role", "is_owner", "clinic_id", "branch_id"
       )
       VALUES (
         $1, $2, $3, 'active'::${schemaIdent}."UserStatus", TRUE,
         $4::uuid, $5::uuid, 'owner'::${schemaIdent}."ProfileRole", TRUE, $5::uuid, $6::uuid
       )
       ON CONFLICT ("auth_user_id") DO UPDATE SET
         "full_name" = COALESCE(EXCLUDED."full_name", ${schemaIdent}."profiles"."full_name"),
         "email" = COALESCE(EXCLUDED."email", ${schemaIdent}."profiles"."email"),
         "phone" = COALESCE(EXCLUDED."phone", ${schemaIdent}."profiles"."phone"),
         "status" = 'active'::${schemaIdent}."UserStatus",
         "is_profile_completed" = TRUE,
         "tenant_id" = EXCLUDED."tenant_id",
         "role" = 'owner'::${schemaIdent}."ProfileRole",
         "is_owner" = TRUE,
         "clinic_id" = EXCLUDED."clinic_id",
         "branch_id" = COALESCE(${schemaIdent}."profiles"."branch_id", EXCLUDED."branch_id")
       RETURNING "id"`,
      [
        row.owner_full_name ?? row.tenant_name,
        row.owner_email,
        row.owner_phone ?? row.contact_phone,
        row.owner_auth_user_id,
        clinicId,
        mainBranchId,
      ],
    );
    const ownerProfileId = ownerProfileRes.rows[0].id;

    await client.query(
      `INSERT INTO ${schemaIdent}."profile_branches" (
         "profile_id", "clinic_id", "branch_id", "is_primary"
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, TRUE)
       ON CONFLICT ("profile_id", "clinic_id", "branch_id") DO UPDATE SET "is_primary" = TRUE`,
      [ownerProfileId, clinicId, mainBranchId],
    );

    for (const specialtyId of doctorSpecialtyIds) {
      await client.query(
        `INSERT INTO ${schemaIdent}."doctor_specialties" ("profile_id", "specialty_id")
         VALUES ($1::uuid, $2::uuid)
         ON CONFLICT DO NOTHING`,
        [ownerProfileId, specialtyId],
      );
    }

    // 5. Ensure default RBAC roles exist and assign 'Tenant Owner' to owner profile
    await client.query(
      `SELECT ${schemaIdent}.seed_tenant_default_rbac($1::uuid)`,
      [clinicId],
    );

    const roleRes = await client.query<{ id: string }>(
      `SELECT "id"
         FROM ${schemaIdent}."roles"
        WHERE "tenant_id" = $1::uuid
          AND "name" = 'Tenant Owner'
          AND "deleted_at" IS NULL
        LIMIT 1`,
      [clinicId],
    );
    const ownerRoleId = roleRes.rows[0]?.id;
    if (!ownerRoleId) {
      throw new Error(
        `Tenant Owner role was not seeded in "${validatedSchema}.roles" for clinic ${clinicId}.`,
      );
    }

    await client.query(
      `INSERT INTO ${schemaIdent}."user_roles" (
         "tenant_id", "profile_id", "role_id", "is_active"
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, TRUE)
       ON CONFLICT ("tenant_id", "profile_id", "role_id") DO UPDATE SET
         "is_active" = TRUE,
         "deleted_at" = NULL`,
      [clinicId, ownerProfileId, ownerRoleId],
    );

    // 6. Seed default tenant_configuration singleton
    const clinicProfilePayload = {
      name: primaryClinicName,
      email: row.contact_email ?? row.owner_email,
      phone: row.contact_phone ?? row.owner_phone,
      country_id: row.country_id,
      country_iso2: row.country_iso2,
      country_name: row.country_name,
      address: row.address,
      registration_number: row.registration_number,
    };

    await client.query(
      `INSERT INTO ${schemaIdent}."tenant_configuration" (
         "singleton_key", "clinic_profile", "branding", "default_branch_id",
         "currency", "timezone", "locale", "enabled_modules",
         "operational_settings", "notification_preferences"
       )
       VALUES (
         'default', $1::jsonb, '{}'::jsonb, $2::uuid,
         $3, $4, $5, $6::jsonb,
         '{}'::jsonb, '{}'::jsonb
       )
       ON CONFLICT ("singleton_key") DO UPDATE SET
         "clinic_profile" = EXCLUDED."clinic_profile",
         "default_branch_id" = COALESCE(${schemaIdent}."tenant_configuration"."default_branch_id", EXCLUDED."default_branch_id"),
         "enabled_modules" = EXCLUDED."enabled_modules"`,
      [
        JSON.stringify(clinicProfilePayload),
        mainBranchId,
        currency.slice(0, 8),
        timezone.slice(0, 64),
        locale.slice(0, 16),
        JSON.stringify(modules.modulesMap),
      ],
    );

    // 7. Link central clinic_core.tenant_memberships -> tenant_profile_id + active
    await client.query(
      `INSERT INTO clinic_core."tenant_memberships" (
         "user_id", "tenant_id", "tenant_profile_id", "role", "is_primary_owner", "status"
       )
       VALUES (
         $1::uuid, $2::uuid, $3::uuid,
         'owner'::clinic_core."TenantMembershipRole",
         TRUE,
         'active'::clinic_core."TenantMembershipStatus"
       )
       ON CONFLICT ("user_id", "tenant_id") DO UPDATE SET
         "tenant_profile_id" = EXCLUDED."tenant_profile_id",
         "role" = 'owner'::clinic_core."TenantMembershipRole",
         "is_primary_owner" = TRUE,
         "status" = 'active'::clinic_core."TenantMembershipStatus"`,
      [row.owner_user_id, safeTenantId, ownerProfileId],
    );

    await client.query("COMMIT");

    return {
      tenantId: safeTenantId,
      schemaName: validatedSchema,
      clinicId,
      mainBranchId,
      ownerProfileId,
      ownerRoleId,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}
