import { Pool, type PoolConfig } from "pg";
import { buildPoolConfig } from "@/lib/prisma";

const DEFAULT_DIRECT_ADMIN_POOL_MAX = 3;

const globalForDbPools = globalThis as unknown as {
  sharedPgPool: Pool | undefined;
  sharedPgPoolConfigKey: string | undefined;
  directAdminPool: Pool | undefined;
  directAdminPoolUrl: string | undefined;
};

function attachPoolErrorHandler(pool: Pool, label: string): Pool {
  pool.on("error", (err) => {
    console.error(`[${label}] Unexpected error on idle client:`, err);
  });
  return pool;
}

/**
 * Shared PgBouncer/Supavisor-resilient `pg.Pool` used by `prismaCore` and all
 * cached `getTenantPrisma(schemaName)` adapters. Evicting a tenant PrismaClient
 * must never close this pool (`disposeExternalPool: false`).
 */
export function getSharedPgPool(): Pool {
  const config: PoolConfig = buildPoolConfig();
  const key = JSON.stringify({
    connectionString: config.connectionString,
    max: config.max,
    idleTimeoutMillis: config.idleTimeoutMillis,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    keepAlive: config.keepAlive,
    keepAliveInitialDelayMillis: config.keepAliveInitialDelayMillis,
  });

  if (
    globalForDbPools.sharedPgPool &&
    globalForDbPools.sharedPgPoolConfigKey === key
  ) {
    return globalForDbPools.sharedPgPool;
  }

  if (globalForDbPools.sharedPgPool) {
    void globalForDbPools.sharedPgPool.end().catch(() => {});
  }

  const nextPool = attachPoolErrorHandler(new Pool(config), "shared-pg.Pool");
  globalForDbPools.sharedPgPool = nextPool;
  globalForDbPools.sharedPgPoolConfigKey = key;
  return nextPool;
}

/**
 * Direct PostgreSQL session pool (`DIRECT_URL`, fallback `DATABASE_URL`) used
 * strictly for DDL provisioning, advisory-locked schema migrations, and
 * cross-schema verification scripts — never for general request traffic.
 */
export function getDirectAdminPool(): Pool {
  const directUrl =
    process.env.DIRECT_URL?.trim() || process.env.DATABASE_URL?.trim() || "";
  if (!directUrl) {
    throw new Error(
      "DIRECT_URL or DATABASE_URL must be configured for admin DDL operations.",
    );
  }

  if (
    globalForDbPools.directAdminPool &&
    globalForDbPools.directAdminPoolUrl === directUrl
  ) {
    return globalForDbPools.directAdminPool;
  }

  if (globalForDbPools.directAdminPool) {
    void globalForDbPools.directAdminPool.end().catch(() => {});
  }

  const baseConfig = buildPoolConfig();
  const adminPool = attachPoolErrorHandler(
    new Pool({
      ...baseConfig,
      connectionString: directUrl,
      max: DEFAULT_DIRECT_ADMIN_POOL_MAX,
    }),
    "direct-admin-pg.Pool",
  );

  globalForDbPools.directAdminPool = adminPool;
  globalForDbPools.directAdminPoolUrl = directUrl;
  return adminPool;
}
