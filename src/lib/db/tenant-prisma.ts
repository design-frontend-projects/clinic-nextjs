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

const globalForTenantPrisma = globalThis as unknown as {
  tenantPrismaCache: Map<string, CachedTenantEntry> | undefined;
};

const tenantTransientRetryExtension = TenantPrisma.defineExtension({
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

const tenantSoftDeleteExtension = TenantPrisma.defineExtension({
  name: "soft-delete-filter",
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        return executeWithSoftDeleteFilter(model, operation, args, query);
      },
    },
  },
});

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

  const base = new GeneratedTenantPrismaClient({ adapter });
  const extended = base
    .$extends(tenantTransientRetryExtension)
    .$extends(tenantSoftDeleteExtension) as unknown as TenantPrismaClient;

  return { base, extended };
}

function getOrCreateTenantEntry(schemaName: string): CachedTenantEntry {
  const validatedSchema = assertValidTenantSchemaName(schemaName);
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
