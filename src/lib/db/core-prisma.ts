import { PrismaPg } from "@prisma/adapter-pg";
import {
  Prisma as CorePrisma,
  PrismaClient as GeneratedCorePrismaClient,
} from "@/generated/prisma-core";
import { runWithTransientDbRetry } from "@/lib/prisma-retry";
import { getSharedPgPool } from "@/lib/db/pool";

export type CorePrismaClient = GeneratedCorePrismaClient;

const globalForCorePrisma = globalThis as unknown as {
  prismaCore: CorePrismaClient | undefined;
};

const coreTransientRetryExtension = CorePrisma.defineExtension({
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

function createCorePrismaClient(): CorePrismaClient {
  const adapter = new PrismaPg(getSharedPgPool(), {
    schema: "clinic_core",
    disposeExternalPool: false,
  });

  const base = new GeneratedCorePrismaClient({ adapter });
  return base.$extends(coreTransientRetryExtension) as unknown as CorePrismaClient;
}

/**
 * Platform-level Prisma 7 client bound to `clinic_core` (plus read-only
 * `public.specialties` via `multiSchema`), sharing the resilient `pg.Pool`.
 */
export const prismaCore: CorePrismaClient =
  globalForCorePrisma.prismaCore ??
  (() => {
    const client = createCorePrismaClient();
    if (process.env.NODE_ENV !== "production") {
      globalForCorePrisma.prismaCore = client;
    }
    return client;
  })();
