import type { PoolClient } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockFindUniqueTenant,
  mockUpdateTenant,
  mockFindFirstJob,
  mockCreateJob,
  mockApplyMigrations,
  mockInitData,
  mockVerifySchema,
  mockConnect,
  mockRelease,
} = vi.hoisted(() => ({
  mockFindUniqueTenant: vi.fn(),
  mockUpdateTenant: vi.fn(),
  mockFindFirstJob: vi.fn(),
  mockCreateJob: vi.fn(),
  mockApplyMigrations: vi.fn(),
  mockInitData: vi.fn(),
  mockVerifySchema: vi.fn(),
  mockConnect: vi.fn(),
  mockRelease: vi.fn(),
}));

vi.mock("@/lib/db/core-prisma", () => ({
  prismaCore: {
    tenants: {
      findUnique: (...args: unknown[]) => mockFindUniqueTenant(...args),
      update: (...args: unknown[]) => mockUpdateTenant(...args),
    },
    provisioning_jobs: {
      findFirst: (...args: unknown[]) => mockFindFirstJob(...args),
      create: (...args: unknown[]) => mockCreateJob(...args),
    },
    tenant_onboarding_history: { create: vi.fn() },
    platform_audit_logs: { create: vi.fn() },
  },
}));

vi.mock("@/lib/db/pool", () => ({
  getDirectAdminPool: () => ({
    connect: (...args: unknown[]) => mockConnect(...args),
  }),
}));

vi.mock("@/lib/provisioning/tenant-migration-runner", () => ({
  applyPendingTenantMigrations: (...args: unknown[]) =>
    mockApplyMigrations(...args),
}));

vi.mock("@/lib/provisioning/tenant-initializer", () => ({
  initializeTenantOperationalData: (...args: unknown[]) => mockInitData(...args),
}));

vi.mock("@/lib/provisioning/schema-verifier", () => ({
  verifyTenantSchema: (...args: unknown[]) => mockVerifySchema(...args),
}));

import {
  claimNextProvisioningJob,
  claimProvisioningJobById,
  enqueueProvisioningJob,
  executeProvisioningJob,
  processProvisioningJobById,
  type ClaimedProvisioningJob,
} from "@/lib/provisioning/provisioning-worker";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "99999999-9999-4999-8999-999999999999";
const SUB_ID = "88888888-8888-4888-8888-888888888888";
const OWNER_USER_ID = "77777777-7777-4777-8777-777777777777";

function makeBaseJob(overrides: Partial<ClaimedProvisioningJob> = {}): ClaimedProvisioningJob {
  return {
    id: JOB_ID,
    tenant_id: TENANT_ID,
    schema_name: "acme_clinic_schema",
    job_type: "initial_provision",
    status: "running",
    target_migration_version: "0001",
    attempt_count: 1,
    max_attempts: 3,
    current_step: null,
    locked_by: "worker-test",
    ...overrides,
  };
}

describe("provisioning-worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApplyMigrations.mockResolvedValue({
      tenantId: TENANT_ID,
      schemaName: "acme_clinic_schema",
      appliedVersions: ["0001"],
      skippedVersions: [],
      currentVersion: "0001",
    });
    mockInitData.mockResolvedValue({
      tenantId: TENANT_ID,
      schemaName: "acme_clinic_schema",
      clinicId: TENANT_ID,
      mainBranchId: "33333333-3333-4333-8333-333333333333",
      ownerProfileId: "44444444-4444-4444-8444-444444444444",
      ownerRoleId: "55555555-5555-4555-8555-555555555555",
    });
    mockVerifySchema.mockResolvedValue({
      ok: true,
      schemaName: "acme_clinic_schema",
      expectedVersion: "0001",
      appliedVersion: "0001",
      checksumMatched: true,
      tableCount: 61,
      missingCriticalTables: [],
      rlsDisabledTables: [],
      tablesWithoutPolicies: [],
      permissiveTruePolicies: [],
      missingFunctions: [],
      mutableSearchPathFunctions: [],
      exposedGrantsCount: 0,
      hasDefaultConfig: true,
      hasPrimaryClinic: true,
      hasPrimaryBranch: true,
      hasOwnerProfile: true,
      hasOwnerRbacRole: true,
      errors: [],
    });
    mockConnect.mockResolvedValue({ query: vi.fn(), release: mockRelease });
  });

  it("deduplicates enqueueProvisioningJob when an active job already exists", async () => {
    mockFindUniqueTenant.mockResolvedValueOnce({
      id: TENANT_ID,
      schema_name: "acme_clinic_schema",
    });
    mockFindFirstJob.mockResolvedValueOnce({
      id: JOB_ID,
      tenant_id: TENANT_ID,
      schema_name: "acme_clinic_schema",
      job_type: "initial_provision",
      status: "queued",
      target_migration_version: "0001",
      attempt_count: 0,
      max_attempts: 3,
      current_step: null,
      locked_by: null,
    });

    const res = await enqueueProvisioningJob({ tenantId: TENANT_ID });
    expect(res.deduplicated).toBe(true);
    expect(res.job.id).toBe(JOB_ID);
    expect(mockCreateJob).not.toHaveBeenCalled();
  });

  it("claims next job using FOR UPDATE SKIP LOCKED and sets tenant provisioning_status=running", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes("FOR UPDATE SKIP LOCKED")) {
          return { rows: [makeBaseJob()] };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const job = await claimNextProvisioningJob(client, "worker-1", 15);
    expect(job?.id).toBe(JOB_ID);
    expect(queries[0]).toContain("FOR UPDATE SKIP LOCKED");
    expect(
      queries.some((q) =>
        q.includes(`"provisioning_status" = 'running'::clinic_core."TenantProvisioningStatus"`),
      ),
    ).toBe(true);
  });

  it("runs all 5 initial_provision steps in order and activates tenant only after verification passes", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM clinic_core."tenants" t')) {
          return {
            rows: [
              {
                id: TENANT_ID,
                schema_name: "acme_clinic_schema",
                approval_status: "approved",
                status: "provisioning",
                owner_user_id: OWNER_USER_ID,
                subscription_id: SUB_ID,
                plan_status: "active",
              },
            ],
          };
        }
        if (sql.includes('UPDATE clinic_core."tenants"') && sql.includes("RETURNING")) {
          return {
            rows: [
              {
                tenant_name: "Acme Clinic",
                owner_user_id: OWNER_USER_ID,
                status: "active",
              },
            ],
          };
        }
        if (sql.includes('FROM clinic_core."users"')) {
          return { rows: [{ id: "66666666-6666-4666-8666-666666666666" }] };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const result = await executeProvisioningJob(client, makeBaseJob());

    expect(result.status).toBe("completed");
    expect(mockApplyMigrations).toHaveBeenCalledTimes(1);
    expect(mockInitData).toHaveBeenCalledTimes(1);
    expect(mockVerifySchema).toHaveBeenCalledTimes(1);
    expect(
      queries.some((q) =>
        q.includes(`"status" = 'active'::clinic_core."TenantStatus"`),
      ),
    ).toBe(true);
  });

  it("requeues without activating tenant when verification fails and retries remain", async () => {
    mockVerifySchema.mockResolvedValueOnce({
      ok: false,
      schemaName: "acme_clinic_schema",
      expectedVersion: "0001",
      appliedVersion: "0001",
      checksumMatched: true,
      tableCount: 60,
      missingCriticalTables: ["patients"],
      rlsDisabledTables: [],
      tablesWithoutPolicies: [],
      permissiveTruePolicies: [],
      missingFunctions: [],
      mutableSearchPathFunctions: [],
      exposedGrantsCount: 0,
      hasDefaultConfig: false,
      hasPrimaryClinic: true,
      hasPrimaryBranch: true,
      hasOwnerProfile: true,
      hasOwnerRbacRole: true,
      errors: ["Missing patients table"],
    });

    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM clinic_core."tenants" t')) {
          return {
            rows: [
              {
                id: TENANT_ID,
                schema_name: "acme_clinic_schema",
                approval_status: "approved",
                status: "provisioning",
                owner_user_id: OWNER_USER_ID,
                subscription_id: SUB_ID,
                plan_status: "active",
              },
            ],
          };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const result = await executeProvisioningJob(
      client,
      makeBaseJob({ attempt_count: 1, max_attempts: 3 }),
    );

    expect(result.status).toBe("requeued");
    expect(result.error).toContain("Schema verification failed");
    expect(
      queries.some((q) =>
        q.includes(`"status" = 'active'::clinic_core."TenantStatus"`),
      ),
    ).toBe(false);
    expect(
      queries.some(
        (q) =>
          q.includes('UPDATE clinic_core."provisioning_jobs"') &&
          q.includes(`"status" = 'queued'`),
      ),
    ).toBe(true);
  });

  it("marks job failed and tenant provisioning_status=failed when max_attempts is exhausted", async () => {
    mockApplyMigrations.mockRejectedValueOnce(new Error("Disk full"));

    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes('FROM clinic_core."tenants" t')) {
          return {
            rows: [
              {
                id: TENANT_ID,
                schema_name: "acme_clinic_schema",
                approval_status: "approved",
                status: "provisioning",
                owner_user_id: OWNER_USER_ID,
                subscription_id: SUB_ID,
                plan_status: "active",
              },
            ],
          };
        }
        if (sql.includes('FROM clinic_core."users"')) {
          return { rows: [{ id: "66666666-6666-4666-8666-666666666666" }] };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const result = await executeProvisioningJob(
      client,
      makeBaseJob({ attempt_count: 3, max_attempts: 3 }),
    );

    expect(result.status).toBe("failed");
    expect(result.error).toContain("Disk full");
    expect(
      queries.some((q) =>
        q.includes(`"provisioning_status" = 'failed'::clinic_core."TenantProvisioningStatus"`),
      ),
    ).toBe(true);
    expect(
      queries.some((q) =>
        q.includes(`"status" = 'active'::clinic_core."TenantStatus"`),
      ),
    ).toBe(false);
  });

  it("claimProvisioningJobById claims a specific queued job with FOR UPDATE SKIP LOCKED and updates tenant status", async () => {
    const queries: string[] = [];
    const client = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes("FOR UPDATE SKIP LOCKED")) {
          return { rows: [makeBaseJob()] };
        }
        return { rows: [] };
      }),
    } as unknown as PoolClient;

    const job = await claimProvisioningJobById(client, JOB_ID, "worker-direct");
    expect(job?.id).toBe(JOB_ID);
    expect(queries[0]).toContain(`WHERE "id" = $1::uuid`);
    expect(queries[0]).toContain("FOR UPDATE SKIP LOCKED");
    expect(
      queries.some((q) =>
        q.includes(
          `"provisioning_status" = 'running'::clinic_core."TenantProvisioningStatus"`,
        ),
      ),
    ).toBe(true);
  });

  it("processProvisioningJobById claims and executes the specified job on DIRECT_URL pool and releases client", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FOR UPDATE SKIP LOCKED")) {
        return { rows: [makeBaseJob()] };
      }
      if (sql.includes('FROM clinic_core."tenants" t')) {
        return {
          rows: [
            {
              id: TENANT_ID,
              schema_name: "acme_clinic_schema",
              approval_status: "approved",
              status: "provisioning",
              owner_user_id: OWNER_USER_ID,
              subscription_id: SUB_ID,
              plan_status: "active",
            },
          ],
        };
      }
      if (
        sql.includes('UPDATE clinic_core."tenants"') &&
        sql.includes("RETURNING")
      ) {
        return {
          rows: [
            {
              tenant_name: "Acme Clinic",
              owner_user_id: OWNER_USER_ID,
              status: "active",
            },
          ],
        };
      }
      if (sql.includes('FROM clinic_core."users"')) {
        return { rows: [{ id: "66666666-6666-4666-8666-666666666666" }] };
      }
      return { rows: [] };
    });
    mockConnect.mockResolvedValueOnce({ query, release: mockRelease });

    const res = await processProvisioningJobById(JOB_ID, {
      workerId: "worker-immediate",
    });

    expect(res.claimed).toBe(true);
    expect(res.status).toBe("completed");
    expect(mockApplyMigrations).toHaveBeenCalledTimes(1);
    expect(mockInitData).toHaveBeenCalledTimes(1);
    expect(mockVerifySchema).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });
});
