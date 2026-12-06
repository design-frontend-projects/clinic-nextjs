import { statSync } from "fs";
import { createRequire } from "module";
import path from "path";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  Prisma as CorePrisma,
  PrismaClient as GeneratedCorePrismaClient,
} from "@/generated/prisma-core";
import { runWithTransientDbRetry } from "@/lib/prisma-retry";
import { getSharedPgPool } from "@/lib/db/pool";

export type CorePrismaClient = GeneratedCorePrismaClient;

type RuntimeField = { name: string };
type RuntimeCoreClient = CorePrismaClient & {
  _runtimeDataModel?: {
    models?: Record<string, { fields?: RuntimeField[] }>;
  };
};

type CorePrismaModule = {
  Prisma: typeof CorePrisma;
  PrismaClient: typeof GeneratedCorePrismaClient;
};

const isProduction = process.env.NODE_ENV === "production";
const CORE_SCHEMA_SEGMENTS = ["prisma", "core.prisma"] as const;
const GENERATED_CORE_DIR_SEGMENTS = ["src", "generated", "prisma-core"] as const;
const GENERATED_CORE_ENTRY_SEGMENTS = [
  "src",
  "generated",
  "prisma-core",
  "index.js",
] as const;
const DEV_SCHEMA_CHECK_INTERVAL_MS = 1_000;
const NON_DELEGATE_PROPS = new Set([
  "then",
  "catch",
  "finally",
  "toJSON",
  "toString",
  "valueOf",
]);

const globalForCorePrisma = globalThis as unknown as {
  prismaCoreBase: CorePrismaClient | undefined;
  prismaCore: CorePrismaClient | undefined;
  prismaCoreSchemaMtime: number | null | undefined;
  prismaCoreStaleWarnKey: string | undefined;
};

function getNodeRequire(fromPath: string): NodeRequire {
  return createRequire(fromPath);
}

function getCoreSchemaFileMtime(): number | null {
  try {
    return statSync(path.join(process.cwd(), ...CORE_SCHEMA_SEGMENTS)).mtimeMs;
  } catch {
    return null;
  }
}

function getGeneratedCoreClientMtime(): number | null {
  try {
    return statSync(
      path.join(process.cwd(), ...GENERATED_CORE_ENTRY_SEGMENTS),
    ).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Returns true when `prisma/core.prisma` has been modified more recently than
 * the generated `src/generated/prisma-core` client artifact on disk.
 */
export function isGeneratedCoreClientStale(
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
 * Verify that a core PrismaClient instance exposes the current `clinic_core`
 * delegates and schema fields expected by the application.
 */
export function hasCurrentCoreSchema(
  client: CorePrismaClient | undefined,
): client is CorePrismaClient {
  if (!client) return false;
  const runtime = client as RuntimeCoreClient;
  if (!("tenants" in runtime)) return false;
  if (!("tenant_registrations" in runtime)) return false;
  if (!("tenant_subscriptions" in runtime)) return false;
  if (!("provisioning_jobs" in runtime)) return false;

  const models = runtime._runtimeDataModel?.models;
  const registrationFields = models?.tenant_registrations?.fields;
  if (
    Array.isArray(registrationFields) &&
    !registrationFields.some((f) => f.name === "schema_name")
  ) {
    return false;
  }

  const tenantFields = models?.tenants?.fields;
  if (
    Array.isArray(tenantFields) &&
    (!tenantFields.some((f) => f.name === "schema_name") ||
      !tenantFields.some((f) => f.name === "provisioning_status"))
  ) {
    return false;
  }

  return true;
}

function loadFreshCorePrismaModuleFromDisk(): CorePrismaModule | null {
  try {
    const nodeReq = getNodeRequire(path.join(process.cwd(), "package.json"));
    const generatedDir = path.join(
      process.cwd(),
      ...GENERATED_CORE_DIR_SEGMENTS,
    );
    const generatedEntry = path.join(
      process.cwd(),
      ...GENERATED_CORE_ENTRY_SEGMENTS,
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
    return nodeReq(generatedEntry) as CorePrismaModule;
  } catch {
    return null;
  }
}

function extendCoreClientWithRetry(
  base: CorePrismaClient,
  prismaNamespace: typeof CorePrisma,
): CorePrismaClient {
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

  return base.$extends(retryExtension) as unknown as CorePrismaClient;
}

function createCoreClientPair(forceReloadFromDisk = false): {
  base: CorePrismaClient;
  extended: CorePrismaClient;
} {
  const adapter = new PrismaPg(getSharedPgPool(), {
    schema: "clinic_core",
    disposeExternalPool: false,
  });

  if (!isProduction && forceReloadFromDisk) {
    const freshMod = loadFreshCorePrismaModuleFromDisk();
    if (freshMod) {
      const base = new freshMod.PrismaClient({ adapter });
      return {
        base,
        extended: extendCoreClientWithRetry(base, freshMod.Prisma),
      };
    }
  }

  const initial = new GeneratedCorePrismaClient({ adapter });
  if (hasCurrentCoreSchema(initial) || isProduction) {
    return {
      base: initial,
      extended: extendCoreClientWithRetry(initial, CorePrisma),
    };
  }

  const freshMod = loadFreshCorePrismaModuleFromDisk();
  if (freshMod) {
    const base = new freshMod.PrismaClient({ adapter });
    return {
      base,
      extended: extendCoreClientWithRetry(base, freshMod.Prisma),
    };
  }

  return {
    base: initial,
    extended: extendCoreClientWithRetry(initial, CorePrisma),
  };
}

let lastCoreSchemaCheckAt = 0;

function ensureCurrentCoreDevClient(missingProp?: string): CorePrismaClient {
  const now = Date.now();
  const cachedBase = globalForCorePrisma.prismaCoreBase;
  const cachedExtended = globalForCorePrisma.prismaCore;

  const missingOnCached =
    missingProp !== undefined &&
    !missingProp.startsWith("_") &&
    !NON_DELEGATE_PROPS.has(missingProp) &&
    cachedBase !== undefined &&
    !(missingProp in cachedBase);

  const shouldCheckDisk =
    !cachedBase ||
    !cachedExtended ||
    missingOnCached ||
    !hasCurrentCoreSchema(cachedBase) ||
    now - lastCoreSchemaCheckAt >= DEV_SCHEMA_CHECK_INTERVAL_MS;

  if (!shouldCheckDisk && cachedBase && cachedExtended) {
    return cachedExtended;
  }

  lastCoreSchemaCheckAt = now;
  const currentMtime = getGeneratedCoreClientMtime();
  const schemaMtime = getCoreSchemaFileMtime();
  if (
    process.env.NODE_ENV !== "test" &&
    isGeneratedCoreClientStale(schemaMtime, currentMtime)
  ) {
    const staleKey = `${schemaMtime}:${currentMtime}`;
    if (globalForCorePrisma.prismaCoreStaleWarnKey !== staleKey) {
      globalForCorePrisma.prismaCoreStaleWarnKey = staleKey;
      console.warn(
        '[prisma-core] prisma/core.prisma is newer than src/generated/prisma-core. Run "pnpm run prisma:generate" to avoid schema/column mismatch errors.',
      );
    }
  }

  const mtimeChanged =
    currentMtime !== null &&
    globalForCorePrisma.prismaCoreSchemaMtime !== currentMtime;

  if (
    cachedBase &&
    cachedExtended &&
    hasCurrentCoreSchema(cachedBase) &&
    !mtimeChanged
  ) {
    return cachedExtended;
  }

  const forceReload = mtimeChanged || !hasCurrentCoreSchema(cachedBase);
  const { base: nextBase, extended: nextExtended } =
    createCoreClientPair(forceReload);

  if (cachedBase && cachedBase !== nextBase) {
    void (cachedBase as { $disconnect?: () => Promise<void> })
      .$disconnect?.()
      .catch(() => {});
  }

  globalForCorePrisma.prismaCoreBase = nextBase;
  globalForCorePrisma.prismaCore = nextExtended;
  globalForCorePrisma.prismaCoreSchemaMtime = currentMtime;

  return nextExtended;
}

function createCoreDevReloadProxy(): CorePrismaClient {
  const resolveClient = (prop?: PropertyKey): CorePrismaClient =>
    ensureCurrentCoreDevClient(typeof prop === "string" ? prop : undefined);

  return new Proxy({} as CorePrismaClient, {
    get(_target, prop) {
      const client = resolveClient(prop);
      const value = Reflect.get(client, prop, client);
      return typeof value === "function" ? value.bind(client) : value;
    },
    has(_target, prop) {
      return prop in resolveClient(prop);
    },
    ownKeys() {
      return Reflect.ownKeys(resolveClient());
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(resolveClient(prop), prop);
    },
  });
}

/**
 * Platform-level Prisma 7 client bound to `clinic_core` (plus read-only
 * `public.specialties` via `multiSchema`), sharing the resilient `pg.Pool`.
 */
export const prismaCore: CorePrismaClient = isProduction
  ? createCoreClientPair(false).extended
  : (() => {
      ensureCurrentCoreDevClient();
      return createCoreDevReloadProxy();
    })();
