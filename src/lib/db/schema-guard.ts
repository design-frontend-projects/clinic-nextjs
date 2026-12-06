import { randomUUID } from "crypto";

/**
 * Strict validation, normalization, and safe SQL identifier quoting for
 * Schema-per-Tenant isolation (`{unique_tenant_identifier}_clinic_schema`).
 *
 * PostgreSQL restricts identifiers (`NAMEDATALEN`) to 63 bytes. Every tenant
 * schema name must be lowercase ASCII, start with `[a-z]`, contain only
 * `[a-z0-9_]`, end with `_clinic_schema`, and avoid all system/reserved schemas.
 */

export const TENANT_SCHEMA_SUFFIX = "_clinic_schema";
export const MAX_PG_IDENT_BYTES = 63;
export const MAX_COLLISION_SUFFIX_BYTES = 5; // e.g. "_9999"
export const UUID_SEGMENT_BYTES = 8;
export const MAX_BASE_SLUG_BYTES =
  MAX_PG_IDENT_BYTES -
  TENANT_SCHEMA_SUFFIX.length -
  MAX_COLLISION_SUFFIX_BYTES; // 44 bytes
export const MAX_UUID_SCHEMA_BASE_BYTES =
  MAX_PG_IDENT_BYTES - TENANT_SCHEMA_SUFFIX.length - 1 - UUID_SEGMENT_BYTES; // 40 bytes

export const TENANT_SCHEMA_REGEX = /^[a-z][a-z0-9_]{0,48}_clinic_schema$/;
export const SAFE_PG_IDENT_REGEX = /^[a-z_][a-z0-9_]{0,62}$/;

export const RESERVED_SCHEMA_NAMES: ReadonlySet<string> = new Set([
  "public",
  "clinic_core",
  "auth",
  "storage",
  "realtime",
  "vault",
  "cron",
  "net",
  "pgmq",
  "extensions",
  "graphql",
  "graphql_public",
  "information_schema",
  "supabase_functions",
  "supabase_migrations",
]);

export const RESERVED_SCHEMA_PREFIXES: readonly string[] = [
  "pg_",
  "supabase_",
  "clinic_core_",
];

export class InvalidTenantSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidTenantSchemaError";
  }
}

/**
 * Type guard verifying a candidate string is a strictly valid, non-reserved
 * tenant schema name within PostgreSQL's 63-byte identifier limit.
 */
export function isValidTenantSchemaName(
  schemaName: unknown,
): schemaName is string {
  if (typeof schemaName !== "string") return false;
  if (Buffer.byteLength(schemaName, "utf8") > MAX_PG_IDENT_BYTES) return false;
  if (!TENANT_SCHEMA_REGEX.test(schemaName)) return false;

  if (RESERVED_SCHEMA_NAMES.has(schemaName)) return false;
  for (const prefix of RESERVED_SCHEMA_PREFIXES) {
    if (schemaName.startsWith(prefix)) return false;
  }

  const basePart = schemaName.slice(0, -TENANT_SCHEMA_SUFFIX.length);
  if (basePart.length === 0 || RESERVED_SCHEMA_NAMES.has(basePart)) {
    return false;
  }

  return true;
}

/**
 * Assert and return a validated tenant schema name, throwing
 * `InvalidTenantSchemaError` on any invalid, reserved, or untrusted value.
 */
export function assertValidTenantSchemaName(schemaName: unknown): string {
  if (!isValidTenantSchemaName(schemaName)) {
    throw new InvalidTenantSchemaError(
      `Invalid or disallowed tenant schema name: "${String(schemaName)}"`,
    );
  }
  return schemaName;
}

/**
 * Safely quote a strictly validated PostgreSQL identifier (`[a-z_][a-z0-9_]*`,
 * max 63 bytes). Never accepts arbitrary untrusted strings.
 */
export function quotePgIdent(ident: string): string {
  if (
    typeof ident !== "string" ||
    Buffer.byteLength(ident, "utf8") > MAX_PG_IDENT_BYTES ||
    !SAFE_PG_IDENT_REGEX.test(ident)
  ) {
    throw new InvalidTenantSchemaError(
      `Unsafe PostgreSQL identifier rejected: "${String(ident)}"`,
    );
  }
  return `"${ident}"`;
}

/**
 * Normalize an arbitrary tenant name/slug into a safe ASCII lowercase base
 * identifier suitable for `{base}_clinic_schema` (<= 44 bytes).
 */
export function normalizeTenantBaseSlug(raw: string): string {
  const ascii = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  let cleaned = ascii
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (cleaned.endsWith(TENANT_SCHEMA_SUFFIX)) {
    cleaned = cleaned.slice(0, -TENANT_SCHEMA_SUFFIX.length).replace(/_+$/g, "");
  }

  if (!cleaned) {
    cleaned = "clinic";
  }

  if (!/^[a-z]/.test(cleaned)) {
    cleaned = `t_${cleaned}`;
  }

  for (const prefix of RESERVED_SCHEMA_PREFIXES) {
    if (cleaned.startsWith(prefix)) {
      cleaned = `t_${cleaned}`;
      break;
    }
  }

  if (RESERVED_SCHEMA_NAMES.has(cleaned)) {
    cleaned = `t_${cleaned}`;
  }

  return cleaned
    .slice(0, MAX_BASE_SLUG_BYTES)
    .replace(/_+$/g, "") || "clinic";
}

/**
 * Build a deterministic candidate schema name for a normalized base slug and an
 * optional 1-based collision counter (`collisionIndex >= 2` appends `_2`, `_3`).
 */
export function buildCandidateSchemaName(
  baseSlug: string,
  collisionIndex?: number,
): string {
  const normalizedBase = normalizeTenantBaseSlug(baseSlug);
  const suffix =
    collisionIndex !== undefined && collisionIndex >= 2
      ? `_${Math.trunc(collisionIndex)}`
      : "";

  const maxBaseLen =
    MAX_PG_IDENT_BYTES - TENANT_SCHEMA_SUFFIX.length - suffix.length;
  const trimmedBase =
    normalizedBase.slice(0, maxBaseLen).replace(/_+$/g, "") || "clinic";

  const candidate = `${trimmedBase}${suffix}${TENANT_SCHEMA_SUFFIX}`;
  return assertValidTenantSchemaName(candidate);
}

/**
 * Build a validated tenant schema name combining tenant name, default clinic
 * name (deduplicated when identical or absent), and an 8-hex UUID segment:
 * `{tenant_slug}_{clinic_slug}_{uuid8}_clinic_schema` (strictly <= 63 bytes).
 */
export function buildTenantClinicUuidSchemaName(
  tenantName: string,
  clinicName?: string | null,
  uuidHex?: string,
): string {
  const tenantSlug = normalizeTenantBaseSlug(tenantName);
  const clinicSlug =
    clinicName && clinicName.trim().length > 0
      ? normalizeTenantBaseSlug(clinicName)
      : "";

  let combined =
    clinicSlug && clinicSlug !== tenantSlug
      ? `${tenantSlug}_${clinicSlug}`
      : tenantSlug;

  // Ensure combined slug respects reserved prefixes/names
  for (const prefix of RESERVED_SCHEMA_PREFIXES) {
    if (combined.startsWith(prefix)) {
      combined = `t_${combined}`;
      break;
    }
  }
  if (RESERVED_SCHEMA_NAMES.has(combined)) {
    combined = `t_${combined}`;
  }

  const rawHex = (uuidHex ?? randomUUID()).replace(/[^a-f0-9]/gi, "").toLowerCase();
  const uuid8 =
    rawHex.length >= UUID_SEGMENT_BYTES
      ? rawHex.slice(0, UUID_SEGMENT_BYTES)
      : rawHex.padEnd(UUID_SEGMENT_BYTES, "0");

  const trimmedBase =
    combined.slice(0, MAX_UUID_SCHEMA_BASE_BYTES).replace(/_+$/g, "") ||
    "clinic";
  const candidate = `${trimmedBase}_${uuid8}${TENANT_SCHEMA_SUFFIX}`;
  return assertValidTenantSchemaName(candidate);
}
