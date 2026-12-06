import { statSync } from "fs";
import { createRequire } from "module";
import path from "path";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  Prisma as TenantPrisma,
  PrismaClient as GeneratedTenantPrismaClient,
} from "@/generated/prisma-tenant";
import { runWithTransientDbRetry } from "@/lib/prisma-retry";
import { executeWithSoftDeleteFilter } from "@/lib/prisma-soft-delete";
import { getSharedPgPool } from "@/lib/db/pool";
import { assertValidTenantSchemaName } from "@/lib/db/schema-guard";

export type TenantPrismaClient = GeneratedTenantPrismaClient;

export const DEFAULT_MAX_CACHED_TENANT_CLIENTS = 100;

interface CachedTenantEntry {
  readonly base: TenantPrismaClient;
  readonly extended: TenantPrismaClient;
}

type RuntimeTenantClient = TenantPrismaClient & {
  _runtimeDataModel?: {
    models?: Record<string, unknown>;
  };
};

type TenantPrismaModule = {
  Prisma: typeof TenantPrisma;
  PrismaClient: typeof GeneratedTenantPrismaClient;
};

const TENANT_SCHEMA_SEGMENTS = ["prisma", "tenant.prisma"] as const;
const GENERATED_TENANT_DIR_SEGMENTS = [
  "src",
  "generated",
  "prisma-tenant",
] as const;
const GENERATED_TENANT_ENTRY_SEGMENTS = [
  "src",
  "generated",
  "prisma-tenant",
  "index.js",
] as const;
const DEV_SCHEMA_CHECK_INTERVAL_MS = 1_000;
const REQUIRED_TENANT_MODELS = [
  "clinics",
  "branches",
  "profiles",
  "patients",
  "tenant_configuration",
] as const;

const globalForTenantPrisma = globalThis as unknown as {
  tenantPrismaCache: Map<string, CachedTenantEntry> | undefined;
  tenantPrismaSchemaMtime: number | null | undefined;
  tenantPrismaStaleWarnKey: string | undefined;
  tenantPrismaModule: TenantPrismaModule | undefined;
};

function getNodeRequire(fromPath: string): NodeRequire {
  return createRequire(fromPath);
}

function getTenantSchemaFileMtime(): number | null {
  try {
    return statSync(path.join(process.cwd(), ...TENANT_SCHEMA_SEGMENTS)).mtimeMs;
  } catch {
    return null;
  }
}

function getGeneratedTenantClientMtime(): number | null {
  try {
    return statSync(
      path.join(process.cwd(), ...GENERATED_TENANT_ENTRY_SEGMENTS),
    ).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Returns true when `prisma/tenant.prisma` has been modified more recently than
 * the generated `src/generated/prisma-tenant` client artifact on disk.
 */
export function isGeneratedTenantClientStale(
  schemaMtimeMs: number | null,
  generatedMtimeMs: number | null,
): boolean {
  return (
    schemaMtimeMs !== null &&
    generatedMtimeMs !== null &&
    schemaMtimeMs > generatedMtimeMs
  );
}

/**
 * Verify that a tenant PrismaClient instance exposes the expected tenant
 * schema models when `_runtimeDataModel` is present.
 */
export function hasCurrentTenantSchema(
  client: TenantPrismaClient | undefined,
): client is TenantPrismaClient {
  if (!client) return false;
  const models = (client as RuntimeTenantClient)._runtimeDataModel?.models;
  if (!models) {
    return true;
  }
  return REQUIRED_TENANT_MODELS.every((modelName) => modelName in models);
}

function loadFreshTenantPrismaModuleFromDisk(): TenantPrismaModule | null {
  try {
    const nodeReq = getNodeRequire(path.join(process.cwd(), "package.json"));
    const generatedDir = path.join(
      process.cwd(),
      ...GENERATED_TENANT_DIR_SEGMENTS,
    );
    const generatedEntry = path.join(
      process.cwd(),
      ...GENERATED_TENANT_ENTRY_SEGMENTS,
    );
    const cache = Reflect.get(nodeReq, "cache") as
      | Record<string, unknown>
      | undefined;
    if (cache) {
      const normalizedDir = generatedDir.replaceAll("\\", "/").toLowerCase();
      for (const key of Object.keys(cache)) {
        if (key.replaceAll("\\", "/").toLowerCase().includes(normalizedDir)) {
          delete cache[key];
        }
      }
    }
    return nodeReq(generatedEntry) as TenantPrismaModule;
  } catch {
    return null;
  }
}

function buildTenantExtensions(prismaNamespace: typeof TenantPrisma) {
  const retryExtension = prismaNamespace.defineExtension({
    name: "transient-connection-retry",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          return runWithTransientDbRetry({
            model,
            operation,
            execute: () => query(args),
          });
        },
      },
    },
  });

  const softDeleteExtension = prismaNamespace.defineExtension({
    name: "soft-delete-filter",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          return executeWithSoftDeleteFilter(model, operation, args, query);
        },
      },
    },
  });

  return { retryExtension, softDeleteExtension };
}

const defaultExtensions = buildTenantExtensions(TenantPrisma);

let lastTenantSchemaCheckAt = 0;

function ensureFreshTenantPrismaRuntime(): void {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.NODE_ENV === "test"
  ) {
    return;
  }

  const now = Date.now();
  if (
    globalForTenantPrisma.tenantPrismaSchemaMtime !== undefined &&
    now - lastTenantSchemaCheckAt < DEV_SCHEMA_CHECK_INTERVAL_MS
  ) {
    return;
  }

  lastTenantSchemaCheckAt = now;
  const currentMtime = getGeneratedTenantClientMtime();
  const schemaMtime = getTenantSchemaFileMtime();

  if (isGeneratedTenantClientStale(schemaMtime, currentMtime)) {
    const staleKey = `${schemaMtime}:${currentMtime}`;
    if (globalForTenantPrisma.tenantPrismaStaleWarnKey !== staleKey) {
      globalForTenantPrisma.tenantPrismaStaleWarnKey = staleKey;
      console.warn(
        '[prisma-tenant] prisma/tenant.prisma is newer than src/generated/prisma-tenant. Run "pnpm run prisma:generate" to avoid schema/column mismatch errors.',
      );
    }
  }

  const mtimeChanged =
    globalForTenantPrisma.tenantPrismaSchemaMtime !== undefined &&
    currentMtime !== null &&
    globalForTenantPrisma.tenantPrismaSchemaMtime !== currentMtime;

  if (mtimeChanged) {
    const cache = getCache();
    for (const entry of cache.values()) {
      void entry.base.$disconnect().catch(() => {});
    }
    cache.clear();
    const freshMod = loadFreshTenantPrismaModuleFromDisk();
    if (freshMod) {
      globalForTenantPrisma.tenantPrismaModule = freshMod;
    }
  }

  globalForTenantPrisma.tenantPrismaSchemaMtime = currentMtime;
}

function getCache(): Map<string, CachedTenantEntry> {
  if (!globalForTenantPrisma.tenantPrismaCache) {
    globalForTenantPrisma.tenantPrismaCache = new Map<
      string,
      CachedTenantEntry
    >();
  }
  return globalForTenantPrisma.tenantPrismaCache;
}

function getMaxCacheSize(): number {
  const raw = process.env.TENANT_PRISMA_CACHE_MAX?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_MAX_CACHED_TENANT_CLIENTS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MAX_CACHED_TENANT_CLIENTS;
}

function buildTenantClientPair(schemaName: string): CachedTenantEntry {
  const adapter = new PrismaPg(getSharedPgPool(), {
    schema: schemaName,
    disposeExternalPool: false,
  });

  const activeModule = globalForTenantPrisma.tenantPrismaModule;
  if (activeModule) {
    const base = new activeModule.PrismaClient({ adapter });
    const { retryExtension, softDeleteExtension } = buildTenantExtensions(
      activeModule.Prisma,
    );
    const extended = base
      .$extends(retryExtension)
      .$extends(softDeleteExtension) as unknown as TenantPrismaClient;
    return { base, extended };
  }

  const base = new GeneratedTenantPrismaClient({ adapter });
  const extended = base
    .$extends(defaultExtensions.retryExtension)
    .$extends(defaultExtensions.softDeleteExtension) as unknown as TenantPrismaClient;

  return { base, extended };
}

function getOrCreateTenantEntry(schemaName: string): CachedTenantEntry {
  const validatedSchema = assertValidTenantSchemaName(schemaName);
  ensureFreshTenantPrismaRuntime();
  const cache = getCache();

  const existing = cache.get(validatedSchema);
  if (existing) {
    // Refresh insertion order for LRU eviction.
    cache.delete(validatedSchema);
    cache.set(validatedSchema, existing);
    return existing;
  }

  const maxSize = getMaxCacheSize();
  while (cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) break;
    const evicted = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (evicted) {
      // `disposeExternalPool: false` ensures the shared pg.Pool remains open.
      void evicted.base.$disconnect().catch(() => {});
    }
  }

  const entry = buildTenantClientPair(validatedSchema);
  cache.set(validatedSchema, entry);
  return entry;
}

/**
 * Resolve an isolated, soft-delete-filtered Prisma 7 client bound strictly to
 * `schemaName` (`{identifier}_clinic_schema`). Rejects any invalid or reserved
 * schema name before touching the database.
 */
export function getTenantPrisma(schemaName: string): TenantPrismaClient {
  return getOrCreateTenantEntry(schemaName).extended;
}

/**
 * Resolve an un-extended Prisma 7 client for `schemaName` (exposes tombstoned
 * `deleted_at != null` rows). Use ONLY for RxDB sync PULL/PUSH handlers.
 */
export function getTenantPrismaBase(schemaName: string): TenantPrismaClient {
  return getOrCreateTenantEntry(schemaName).base;
}

/**
 * Evict and disconnect a cached tenant client (e.g., on schema suspension or
 * migration upgrade) without closing the shared `pg.Pool`.
 */
export async function evictTenantPrisma(schemaName: string): Promise<void> {
  const validatedSchema = assertValidTenantSchemaName(schemaName);
  const cache = getCache();
  const entry = cache.get(validatedSchema);
  if (!entry) return;
  cache.delete(validatedSchema);
  await entry.base.$disconnect().catch(() => {});
}

/**
 * Evict and disconnect all cached tenant clients (primarily for test isolation).
 */
export async function clearTenantPrismaCache(): Promise<void> {
  const cache = getCache();
  const entries = Array.from(cache.values());
  cache.clear();
  await Promise.all(entries.map((entry) => entry.base.$disconnect().catch(() => {})));
}

/**
 * Current number of cached tenant PrismaClient entries.
 */
export function getTenantPrismaCacheSize(): number {
  return getCache().size;
}
