import { createHash } from "crypto";
import { readdirSync, readFileSync } from "fs";
import path from "path";
import {
  assertValidTenantSchemaName,
  quotePgIdent,
} from "@/lib/db/schema-guard";

export interface TenantMigrationDescriptor {
  readonly version: string;
  readonly name: string;
  readonly filename: string;
  readonly checksum: string;
  readonly sqlTemplate: string;
}

const TENANT_MIGRATIONS_DIR = path.join(
  process.cwd(),
  "prisma",
  "tenant-migrations",
);

const MIGRATION_FILENAME_REGEX = /^(\d{4,})_([a-z0-9_]+)\.sql$/;

let cachedMigrations: readonly TenantMigrationDescriptor[] | null = null;

/**
 * Load all versioned tenant SQL template migrations from
 * `prisma/tenant-migrations/` in strict ascending version order, computing a
 * deterministic SHA-256 checksum for each template.
 */
export function getTenantMigrations(
  options: { bypassCache?: boolean } = {},
): readonly TenantMigrationDescriptor[] {
  if (cachedMigrations && !options.bypassCache) {
    return cachedMigrations;
  }

  const entries = readdirSync(TENANT_MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const descriptors: TenantMigrationDescriptor[] = [];
  const seenVersions = new Set<string>();

  for (const filename of entries) {
    const match = MIGRATION_FILENAME_REGEX.exec(filename);
    if (!match) {
      throw new Error(
        `Invalid tenant migration filename "${filename}". Expected "<version>_<snake_case_name>.sql".`,
      );
    }

    const [, version, name] = match;
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate tenant migration version "${version}"`);
    }
    seenVersions.add(version);

    const filePath = path.join(TENANT_MIGRATIONS_DIR, filename);
    const sqlTemplate = readFileSync(filePath, "utf8").replaceAll("\r\n", "\n");
    const checksum = createHash("sha256").update(sqlTemplate, "utf8").digest("hex");

    descriptors.push({
      version,
      name,
      filename,
      checksum,
      sqlTemplate,
    });
  }

  if (descriptors.length === 0) {
    throw new Error(
      `No tenant migrations found in ${TENANT_MIGRATIONS_DIR}`,
    );
  }

  cachedMigrations = descriptors;
  return descriptors;
}

/**
 * Return the latest approved tenant template migration version.
 */
export function getLatestTenantMigrationVersion(): string {
  const migrations = getTenantMigrations();
  return migrations[migrations.length - 1].version;
}

/**
 * Render a tenant migration SQL template for a strictly validated tenant schema
 * name (`{identifier}_clinic_schema`). Throws if the schema name is invalid or
 * if any unresolved template placeholder remains after substitution.
 */
export function renderTenantMigrationSql(
  migration: TenantMigrationDescriptor,
  schemaName: string,
): string {
  const validatedSchema = assertValidTenantSchemaName(schemaName);
  const schemaIdent = quotePgIdent(validatedSchema);
  const schemaLiteral = `'${validatedSchema}'`;

  const rendered = migration.sqlTemplate
    .replaceAll("{{SCHEMA_IDENT}}", schemaIdent)
    .replaceAll("{{SCHEMA_LITERAL}}", schemaLiteral);

  if (/\{\{[^}]+\}\}/.test(rendered)) {
    throw new Error(
      `Unresolved template placeholder remaining in migration ${migration.filename}`,
    );
  }

  return rendered;
}
