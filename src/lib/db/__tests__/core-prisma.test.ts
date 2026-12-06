import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CorePrismaClient } from "@/lib/db/core-prisma";

type GlobalCorePrismaState = {
  prismaCoreBase?: CorePrismaClient;
  prismaCore?: CorePrismaClient;
  prismaCoreSchemaMtime?: number | null;
  prismaCoreStaleWarnKey?: string;
};

describe("core-prisma client schema cache validation", () => {
  const globalState = globalThis as unknown as GlobalCorePrismaState;
  const originalBase = globalState.prismaCoreBase;
  const originalCore = globalState.prismaCore;
  const originalMtime = globalState.prismaCoreSchemaMtime;
  const originalWarnKey = globalState.prismaCoreStaleWarnKey;

  beforeEach(() => {
    delete globalState.prismaCoreBase;
    delete globalState.prismaCore;
    delete globalState.prismaCoreSchemaMtime;
    delete globalState.prismaCoreStaleWarnKey;
  });

  afterEach(() => {
    globalState.prismaCoreBase = originalBase;
    globalState.prismaCore = originalCore;
    globalState.prismaCoreSchemaMtime = originalMtime;
    globalState.prismaCoreStaleWarnKey = originalWarnKey;
  });

  it("rejects stale core clients missing tenant_registrations.schema_name or required delegates", async () => {
    const { hasCurrentCoreSchema } = await import("@/lib/db/core-prisma");

    const missingProvisioningJobs = {
      tenants: {},
      tenant_registrations: {},
      tenant_subscriptions: {},
    } as unknown as CorePrismaClient;

    const missingRegistrationSchemaName = {
      tenants: {},
      tenant_registrations: {},
      tenant_subscriptions: {},
      provisioning_jobs: {},
      _runtimeDataModel: {
        models: {
          tenants: {
            fields: [
              { name: "schema_name" },
              { name: "provisioning_status" },
            ],
          },
          tenant_registrations: {
            fields: [{ name: "request_ref" }, { name: "requested_plan_id" }],
          },
        },
      },
    } as unknown as CorePrismaClient;

    const missingTenantProvisioningStatus = {
      tenants: {},
      tenant_registrations: {},
      tenant_subscriptions: {},
      provisioning_jobs: {},
      _runtimeDataModel: {
        models: {
          tenants: {
            fields: [{ name: "schema_name" }],
          },
          tenant_registrations: {
            fields: [{ name: "schema_name" }],
          },
        },
      },
    } as unknown as CorePrismaClient;

    const currentClient = {
      tenants: {},
      tenant_registrations: {},
      tenant_subscriptions: {},
      provisioning_jobs: {},
      _runtimeDataModel: {
        models: {
          tenants: {
            fields: [
              { name: "schema_name" },
              { name: "provisioning_status" },
            ],
          },
          tenant_registrations: {
            fields: [{ name: "schema_name" }],
          },
        },
      },
    } as unknown as CorePrismaClient;

    expect(hasCurrentCoreSchema(undefined)).toBe(false);
    expect(hasCurrentCoreSchema(missingProvisioningJobs)).toBe(false);
    expect(hasCurrentCoreSchema(missingRegistrationSchemaName)).toBe(false);
    expect(hasCurrentCoreSchema(missingTenantProvisioningStatus)).toBe(false);
    expect(hasCurrentCoreSchema(currentClient)).toBe(true);
  });

  it("detects when prisma/core.prisma is newer than the generated client", async () => {
    const { isGeneratedCoreClientStale } = await import("@/lib/db/core-prisma");

    expect(isGeneratedCoreClientStale(2000, 1000)).toBe(true);
    expect(isGeneratedCoreClientStale(1000, 1000)).toBe(false);
    expect(isGeneratedCoreClientStale(1000, 2000)).toBe(false);
    expect(isGeneratedCoreClientStale(null, 1000)).toBe(false);
    expect(isGeneratedCoreClientStale(1000, null)).toBe(false);
    expect(isGeneratedCoreClientStale(null, null)).toBe(false);
  });

  it("replaces a stale globalThis.prismaCoreBase lacking tenant_registrations.schema_name with a fresh client", async () => {
    const staleBase = {
      tenants: {},
      tenant_registrations: {},
      tenant_subscriptions: {},
      provisioning_jobs: {},
      _runtimeDataModel: {
        models: {
          tenants: {
            fields: [
              { name: "schema_name" },
              { name: "provisioning_status" },
            ],
          },
          tenant_registrations: {
            fields: [{ name: "request_ref" }],
          },
        },
      },
    } as unknown as CorePrismaClient;

    globalState.prismaCoreBase = staleBase;
    globalState.prismaCore = staleBase;
    globalState.prismaCoreSchemaMtime = 0;

    const { prismaCore, hasCurrentCoreSchema } = await import(
      "@/lib/db/core-prisma"
    );

    expect("tenant_registrations" in prismaCore).toBe(true);
    expect(typeof prismaCore.tenant_registrations.update).toBe("function");
    expect(globalState.prismaCoreBase).not.toBe(staleBase);
    expect(hasCurrentCoreSchema(globalState.prismaCoreBase)).toBe(true);
  });
});
