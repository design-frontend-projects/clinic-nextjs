import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidTenantSchemaError } from "@/lib/db/schema-guard";

const mockPoolEnd = vi.fn(async () => undefined);
const mockSharedPool = {
  end: mockPoolEnd,
  on: vi.fn(),
  options: {},
};

const mockDisconnect = vi.fn(async () => undefined);

vi.mock("@/lib/db/pool", () => ({
  getSharedPgPool: vi.fn(() => mockSharedPool),
}));

vi.mock("@prisma/adapter-pg", () => ({
  PrismaPg: vi.fn().mockImplementation(function MockPrismaPg(
    _pool: unknown,
    options?: { schema?: string; disposeExternalPool?: boolean },
  ) {
    return { options };
  }),
}));

vi.mock("@/generated/prisma-tenant", () => ({
  Prisma: {
    defineExtension: vi.fn((ext: unknown) => ext),
  },
  PrismaClient: vi.fn().mockImplementation(function MockTenantPrismaClient(
    opts: { adapter: { options?: { schema?: string; disposeExternalPool?: boolean } } },
  ) {
    const schema = opts.adapter.options?.schema ?? "unknown";
    const baseClient = {
      __schema: schema,
      __kind: "base",
      $disconnect: mockDisconnect,
      $extends: vi.fn().mockImplementation(function extendChain(ext: { name?: string }) {
        return {
          ...baseClient,
          __kind: ext?.name ?? "extended",
          $extends: extendChain,
        };
      }),
    };
    return baseClient;
  }),
}));

describe("tenant-prisma client factory & LRU cache", () => {
  const originalCacheMax = process.env.TENANT_PRISMA_CACHE_MAX;

  beforeEach(async () => {
    vi.clearAllMocks();
    delete process.env.TENANT_PRISMA_CACHE_MAX;
    const { clearTenantPrismaCache } = await import("@/lib/db/tenant-prisma");
    await clearTenantPrismaCache();
  });

  afterEach(async () => {
    if (originalCacheMax === undefined) {
      delete process.env.TENANT_PRISMA_CACHE_MAX;
    } else {
      process.env.TENANT_PRISMA_CACHE_MAX = originalCacheMax;
    }
    const { clearTenantPrismaCache } = await import("@/lib/db/tenant-prisma");
    await clearTenantPrismaCache();
  });

  it("rejects invalid, reserved, or untrusted schema names", async () => {
    const { getTenantPrisma, getTenantPrismaBase } = await import(
      "@/lib/db/tenant-prisma"
    );

    const badSchemas = [
      "public",
      "clinic_core",
      "auth",
      "../etc",
      "foo; DROP SCHEMA public",
      "UpperCase_clinic_schema",
    ];

    for (const schema of badSchemas) {
      expect(() => getTenantPrisma(schema)).toThrow(InvalidTenantSchemaError);
      expect(() => getTenantPrismaBase(schema)).toThrow(InvalidTenantSchemaError);
    }
  });

  it("returns cached extended and base clients for the same schema", async () => {
    const {
      getTenantPrisma,
      getTenantPrismaBase,
      getTenantPrismaCacheSize,
    } = await import("@/lib/db/tenant-prisma");
    const { PrismaPg } = await import("@prisma/adapter-pg");

    const ext1 = getTenantPrisma("bluecare_clinic_schema");
    const ext2 = getTenantPrisma("bluecare_clinic_schema");
    const base1 = getTenantPrismaBase("bluecare_clinic_schema");

    expect(ext1).toBe(ext2);
    expect(base1).not.toBe(ext1);
    expect(getTenantPrismaCacheSize()).toBe(1);
    expect(PrismaPg).toHaveBeenCalledWith(mockSharedPool, {
      schema: "bluecare_clinic_schema",
      disposeExternalPool: false,
    });
  });

  it("evicts the least-recently-used client when exceeding capacity without ending the shared pool", async () => {
    process.env.TENANT_PRISMA_CACHE_MAX = "2";
    const { getTenantPrisma, getTenantPrismaCacheSize } = await import(
      "@/lib/db/tenant-prisma"
    );

    const a1 = getTenantPrisma("alpha_clinic_schema");
    getTenantPrisma("beta_clinic_schema");
    // Touch alpha so beta becomes least-recently-used.
    expect(getTenantPrisma("alpha_clinic_schema")).toBe(a1);

    getTenantPrisma("gamma_clinic_schema");

    expect(getTenantPrismaCacheSize()).toBe(2);
    expect(mockDisconnect).toHaveBeenCalledTimes(1);
    expect(mockPoolEnd).not.toHaveBeenCalled();

    // Alpha should still be cached; beta was evicted so calling it creates a fresh instance.
    expect(getTenantPrisma("alpha_clinic_schema")).toBe(a1);
  });

  it("detects stale prisma/tenant.prisma vs generated client and validates tenant runtime schema", async () => {
    const {
      isGeneratedTenantClientStale,
      hasCurrentTenantSchema,
    } = await import("@/lib/db/tenant-prisma");

    expect(isGeneratedTenantClientStale(2000, 1000)).toBe(true);
    expect(isGeneratedTenantClientStale(1000, 1000)).toBe(false);
    expect(isGeneratedTenantClientStale(1000, 2000)).toBe(false);
    expect(isGeneratedTenantClientStale(null, 1000)).toBe(false);
    expect(isGeneratedTenantClientStale(1000, null)).toBe(false);

    expect(hasCurrentTenantSchema(undefined)).toBe(false);
    // Mocked clients without _runtimeDataModel remain valid.
    expect(hasCurrentTenantSchema({} as never)).toBe(true);
    expect(
      hasCurrentTenantSchema({
        _runtimeDataModel: {
          models: {
            clinics: {},
            branches: {},
            profiles: {},
            patients: {},
          },
        },
      } as never),
    ).toBe(false);
    expect(
      hasCurrentTenantSchema({
        _runtimeDataModel: {
          models: {
            clinics: {},
            branches: {},
            profiles: {},
            patients: {},
            tenant_configuration: {},
          },
        },
      } as never),
    ).toBe(true);
  });
});
