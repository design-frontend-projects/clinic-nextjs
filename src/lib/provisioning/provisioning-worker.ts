import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import type { ProvisioningJobType } from "@/generated/prisma-core";
import { prismaCore } from "@/lib/db/core-prisma";
import { getDirectAdminPool } from "@/lib/db/pool";
import { assertValidTenantSchemaName } from "@/lib/db/schema-guard";
import { getLatestTenantMigrationVersion } from "@/lib/provisioning/migration-manifest";
import { verifyTenantSchema } from "@/lib/provisioning/schema-verifier";
import { initializeTenantOperationalData } from "@/lib/provisioning/tenant-initializer";
import { applyPendingTenantMigrations } from "@/lib/provisioning/tenant-migration-runner";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, label: string): string {
  if (typeof value !== "string" || !UUID_REGEX.test(value)) {
    throw new Error(`Invalid UUID for ${label}: "${String(value)}"`);
  }
  return value.toLowerCase();
}

function truncateError(err: unknown, maxLen = 2000): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > maxLen ? `${msg.slice(0, maxLen - 3)}...` : msg;
}

export type ProvisioningStepName =
  | "validate_tenant_and_plan"
  | "create_and_migrate_schema"
  | "initialize_tenant_data"
  | "verify_tenant_schema"
  | "activate_tenant";

export const PROVISIONING_JOB_STEPS: Record<
  ProvisioningJobType,
  readonly ProvisioningStepName[]
> = {
  initial_provision: [
    "validate_tenant_and_plan",
    "create_and_migrate_schema",
    "initialize_tenant_data",
    "verify_tenant_schema",
    "activate_tenant",
  ],
  retry_provision: [
    "validate_tenant_and_plan",
    "create_and_migrate_schema",
    "initialize_tenant_data",
    "verify_tenant_schema",
    "activate_tenant",
  ],
  upgrade_schema: [
    "validate_tenant_and_plan",
    "create_and_migrate_schema",
    "verify_tenant_schema",
  ],
  verify_schema: ["verify_tenant_schema"],
};

export interface ClaimedProvisioningJob {
  readonly id: string;
  readonly tenant_id: string;
  readonly schema_name: string;
  readonly job_type: ProvisioningJobType;
  readonly status: string;
  readonly target_migration_version: string | null;
  readonly attempt_count: number;
  readonly max_attempts: number;
  readonly current_step: string | null;
  readonly locked_by: string | null;
}

export interface ProcessJobResult {
  readonly claimed: boolean;
  readonly jobId?: string;
  readonly tenantId?: string;
  readonly schemaName?: string;
  readonly jobType?: ProvisioningJobType;
  readonly status?: "completed" | "requeued" | "failed";
  readonly error?: string;
}

export interface DrainQueueResult {
  readonly processed: number;
  readonly completed: number;
  readonly requeued: number;
  readonly failed: number;
  readonly jobs: readonly ProcessJobResult[];
}

function isInitialProvisionJob(jobType: ProvisioningJobType): boolean {
  return jobType === "initial_provision" || jobType === "retry_provision";
}

/**
 * Enqueue a tenant provisioning, retry, upgrade, or verification job cleanly,
 * deduplicating when an identical active job is already queued or running.
 */
export async function enqueueProvisioningJob(params: {
  readonly tenantId: string;
  readonly jobType?: ProvisioningJobType;
  readonly targetMigrationVersion?: string;
  readonly maxAttempts?: number;
  readonly createdBy?: string;
}): Promise<{ readonly job: ClaimedProvisioningJob; readonly deduplicated: boolean }> {
  const safeTenantId = assertUuid(params.tenantId, "tenantId");
  const jobType: ProvisioningJobType = params.jobType ?? "initial_provision";

  const tenant = await prismaCore.tenants.findUnique({
    where: { id: safeTenantId },
    select: { id: true, schema_name: true },
  });
  if (!tenant) {
    throw new Error(`Tenant ${safeTenantId} not found.`);
  }

  const schemaName = assertValidTenantSchemaName(tenant.schema_name);

  const existing = await prismaCore.provisioning_jobs.findFirst({
    where: {
      tenant_id: safeTenantId,
      job_type: jobType,
      status: { in: ["queued", "running"] },
    },
    orderBy: { created_at: "asc" },
  });

  if (existing) {
    return {
      job: {
        id: existing.id,
        tenant_id: existing.tenant_id,
        schema_name: existing.schema_name,
        job_type: existing.job_type,
        status: existing.status,
        target_migration_version: existing.target_migration_version,
        attempt_count: existing.attempt_count,
        max_attempts: existing.max_attempts,
        current_step: existing.current_step,
        locked_by: existing.locked_by,
      },
      deduplicated: true,
    };
  }

  const targetVersion =
    params.targetMigrationVersion ?? getLatestTenantMigrationVersion();

  const created = await prismaCore.provisioning_jobs.create({
    data: {
      tenant_id: safeTenantId,
      schema_name: schemaName,
      job_type: jobType,
      status: "queued",
      target_migration_version: targetVersion,
      max_attempts: params.maxAttempts ?? 3,
      created_by: params.createdBy ? assertUuid(params.createdBy, "createdBy") : null,
    },
  });

  return {
    job: {
      id: created.id,
      tenant_id: created.tenant_id,
      schema_name: created.schema_name,
      job_type: created.job_type,
      status: created.status,
      target_migration_version: created.target_migration_version,
      attempt_count: created.attempt_count,
      max_attempts: created.max_attempts,
      current_step: created.current_step,
      locked_by: created.locked_by,
    },
    deduplicated: false,
  };
}

/**
 * Re-queue a failed provisioning tenant cleanly with audit & history tracking.
 */
export async function retryFailedProvisioning(
  tenantId: string,
  actorUserId?: string,
): Promise<{ readonly job: ClaimedProvisioningJob; readonly deduplicated: boolean }> {
  const safeTenantId = assertUuid(tenantId, "tenantId");
  const safeActorId = actorUserId ? assertUuid(actorUserId, "actorUserId") : null;

  const tenant = await prismaCore.tenants.findUnique({
    where: { id: safeTenantId },
    select: {
      id: true,
      schema_name: true,
      approval_status: true,
      provisioning_status: true,
      status: true,
    },
  });

  if (!tenant) {
    throw new Error(`Tenant ${safeTenantId} not found.`);
  }
  if (tenant.approval_status !== "approved") {
    throw new Error(
      `Tenant ${safeTenantId} cannot be provisioned before approval (approval_status=${tenant.approval_status}).`,
    );
  }
  if (tenant.provisioning_status === "completed") {
    throw new Error(
      `Tenant ${safeTenantId} is already completed provisioning.`,
    );
  }

  assertValidTenantSchemaName(tenant.schema_name);

  await prismaCore.tenants.update({
    where: { id: safeTenantId },
    data: {
      status: "provisioning",
      provisioning_status: "queued",
    },
  });

  const enqueued = await enqueueProvisioningJob({
    tenantId: safeTenantId,
    jobType: "retry_provision",
    createdBy: safeActorId ?? undefined,
  });

  await prismaCore.tenant_onboarding_history.create({
    data: {
      tenant_id: safeTenantId,
      event_type: "PROVISIONING_RETRY_QUEUED",
      from_status: tenant.provisioning_status,
      to_status: "queued",
      actor_user_id: safeActorId,
      notes: `Enqueued retry job ${enqueued.job.id}`,
      metadata: {
        job_id: enqueued.job.id,
        deduplicated: enqueued.deduplicated,
      },
    },
  });

  await prismaCore.platform_audit_logs.create({
    data: {
      tenant_id: safeTenantId,
      actor_user_id: safeActorId,
      action: "TENANT_PROVISIONING_RETRY_QUEUED",
      entity_type: "provisioning_jobs",
      entity_id: enqueued.job.id,
      new_values: {
        schema_name: enqueued.job.schema_name,
        deduplicated: enqueued.deduplicated,
      },
    },
  });

  return enqueued;
}

/**
 * Atomically claim the next queued (or stale-locked) provisioning job using
 * PostgreSQL `FOR UPDATE SKIP LOCKED`.
 */
export async function claimNextProvisioningJob(
  client: PoolClient,
  workerId: string,
  staleLockMinutes = 15,
): Promise<ClaimedProvisioningJob | null> {
  const res = await client.query<ClaimedProvisioningJob>(
    `WITH next_job AS (
       SELECT "id"
         FROM clinic_core."provisioning_jobs"
        WHERE (
          "status" = 'queued'::clinic_core."ProvisioningJobStatus"
          OR (
            "status" = 'running'::clinic_core."ProvisioningJobStatus"
            AND "locked_at" IS NOT NULL
            AND "locked_at" < CURRENT_TIMESTAMP - ($2::int * INTERVAL '1 minute')
          )
        )
          AND "attempt_count" < "max_attempts"
        ORDER BY "created_at" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     UPDATE clinic_core."provisioning_jobs" pj
        SET "status" = 'running'::clinic_core."ProvisioningJobStatus",
            "locked_by" = $1,
            "locked_at" = CURRENT_TIMESTAMP,
            "started_at" = COALESCE(pj."started_at", CURRENT_TIMESTAMP),
            "attempt_count" = pj."attempt_count" + 1
       FROM next_job
      WHERE pj."id" = next_job."id"
      RETURNING pj."id", pj."tenant_id", pj."schema_name", pj."job_type",
                pj."status"::text AS status, pj."target_migration_version",
                pj."attempt_count", pj."max_attempts", pj."current_step",
                pj."locked_by"`,
    [workerId, Math.max(1, Math.trunc(staleLockMinutes))],
  );

  const job = res.rows[0] ?? null;
  if (!job) {
    return null;
  }

  if (isInitialProvisionJob(job.job_type)) {
    await client.query(
      `UPDATE clinic_core."tenants"
          SET "provisioning_status" = 'running'::clinic_core."TenantProvisioningStatus"
        WHERE "id" = $1::uuid`,
      [job.tenant_id],
    );
  }

  return job;
}

async function upsertJobStep(
  client: PoolClient,
  params: {
    readonly jobId: string;
    readonly stepName: ProvisioningStepName;
    readonly stepOrder: number;
    readonly status: "running" | "completed" | "failed";
    readonly durationMs?: number;
    readonly errorMessage?: string | null;
    readonly details?: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO clinic_core."provisioning_job_steps" (
       "job_id", "step_name", "step_order", "status", "started_at",
       "completed_at", "duration_ms", "error_message", "details"
     )
     VALUES (
       $1::uuid, $2, $3, $4::clinic_core."ProvisioningStepStatus",
       CURRENT_TIMESTAMP,
       CASE WHEN $4 IN ('completed', 'failed') THEN CURRENT_TIMESTAMP ELSE NULL END,
       $5, $6, $7::jsonb
     )
     ON CONFLICT ("job_id", "step_name") DO UPDATE SET
       "step_order" = EXCLUDED."step_order",
       "status" = EXCLUDED."status",
       "started_at" = CASE WHEN $4 = 'running' THEN CURRENT_TIMESTAMP ELSE clinic_core."provisioning_job_steps"."started_at" END,
       "completed_at" = CASE WHEN $4 IN ('completed', 'failed') THEN CURRENT_TIMESTAMP ELSE NULL END,
       "duration_ms" = COALESCE($5, clinic_core."provisioning_job_steps"."duration_ms"),
       "error_message" = $6,
       "details" = COALESCE($7::jsonb, clinic_core."provisioning_job_steps"."details")`,
    [
      params.jobId,
      params.stepName,
      params.stepOrder,
      params.status,
      params.durationMs ?? null,
      params.errorMessage ?? null,
      params.details ? JSON.stringify(params.details) : null,
    ],
  );
}

async function notifyPlatformUsers(
  client: PoolClient,
  params: {
    readonly tenantId: string;
    readonly title: string;
    readonly body: string;
    readonly category: string;
    readonly priority: string;
    readonly deepLink: string;
    readonly includeOwnerUserId?: string | null;
  },
): Promise<void> {
  const adminRes = await client.query<{ id: string }>(
    `SELECT "id"
       FROM clinic_core."users"
      WHERE "is_platform_admin" = TRUE
        AND "status" = 'active'::clinic_core."CoreUserStatus"`,
  );

  const recipientIds = new Set<string>(adminRes.rows.map((r) => r.id));
  if (params.includeOwnerUserId) {
    recipientIds.add(params.includeOwnerUserId);
  }
  if (recipientIds.size === 0) return;

  const groupId = randomUUID();
  for (const recipientId of recipientIds) {
    await client.query(
      `INSERT INTO clinic_core."platform_notifications" (
         "tenant_id", "group_id", "recipient_user_id",
         "title", "body", "category", "priority", "deep_link"
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8)
       ON CONFLICT ("group_id", "recipient_user_id") DO NOTHING`,
      [
        params.tenantId,
        groupId,
        recipientId,
        params.title,
        params.body,
        params.category,
        params.priority,
        params.deepLink,
      ],
    );
  }
}

/**
 * Execute all steps for an already-claimed provisioning job cleanly, enforcing
 * validation + verification before ever activating a tenant.
 */
export async function executeProvisioningJob(
  client: PoolClient,
  job: ClaimedProvisioningJob,
): Promise<ProcessJobResult> {
  const safeTenantId = assertUuid(job.tenant_id, "job.tenant_id");
  const validatedSchema = assertValidTenantSchemaName(job.schema_name);
  const expectedVersion =
    job.target_migration_version ?? getLatestTenantMigrationVersion();
  const steps = PROVISIONING_JOB_STEPS[job.job_type];

  let activeStep: ProvisioningStepName | null = null;
  let activeStepOrder = 0;
  let stepStartedAt = Date.now();
  let appliedVersion = expectedVersion;

  try {
    for (let idx = 0; idx < steps.length; idx += 1) {
      const stepName = steps[idx];
      activeStep = stepName;
      activeStepOrder = idx + 1;
      stepStartedAt = Date.now();

      await client.query(
        `UPDATE clinic_core."provisioning_jobs"
            SET "current_step" = $2
          WHERE "id" = $1::uuid`,
        [job.id, stepName],
      );

      await upsertJobStep(client, {
        jobId: job.id,
        stepName,
        stepOrder: activeStepOrder,
        status: "running",
      });

      let stepDetails: Record<string, unknown> = {};

      if (stepName === "validate_tenant_and_plan") {
        const tenantRes = await client.query<{
          id: string;
          schema_name: string | null;
          approval_status: string;
          status: string;
          owner_user_id: string;
          subscription_id: string | null;
          plan_status: string | null;
        }>(
          `SELECT t."id", t."schema_name", t."approval_status"::text AS approval_status,
                  t."status"::text AS status, t."owner_user_id",
                  sub."id" AS subscription_id,
                  sp."status"::text AS plan_status
             FROM clinic_core."tenants" t
        LEFT JOIN clinic_core."tenant_subscriptions" sub ON sub."tenant_id" = t."id"
        LEFT JOIN clinic_core."subscription_plans" sp ON sp."id" = sub."plan_id"
            WHERE t."id" = $1::uuid
            LIMIT 1`,
          [safeTenantId],
        );

        const row = tenantRes.rows[0];
        if (!row) {
          throw new Error(`Tenant ${safeTenantId} does not exist in clinic_core.`);
        }
        if (row.approval_status !== "approved") {
          throw new Error(
            `Tenant ${safeTenantId} is not approved (approval_status=${row.approval_status}).`,
          );
        }
        if (row.schema_name !== validatedSchema) {
          throw new Error(
            `Tenant schema mismatch: expected "${row.schema_name}", job targeted "${validatedSchema}".`,
          );
        }
        if (!row.subscription_id) {
          throw new Error(
            `Tenant ${safeTenantId} has no subscription record in clinic_core.tenant_subscriptions.`,
          );
        }
        if (row.plan_status !== "active") {
          throw new Error(
            `Tenant ${safeTenantId} subscription plan is not active (status=${row.plan_status}).`,
          );
        }

        stepDetails = {
          schema_name: validatedSchema,
          subscription_id: row.subscription_id,
          approval_status: row.approval_status,
        };
      } else if (stepName === "create_and_migrate_schema") {
        const migResult = await applyPendingTenantMigrations(client, {
          tenantId: safeTenantId,
          schemaName: validatedSchema,
          targetVersion: expectedVersion,
        });
        appliedVersion = migResult.currentVersion ?? expectedVersion;
        stepDetails = {
          applied_versions: migResult.appliedVersions,
          skipped_versions: migResult.skippedVersions,
          current_version: appliedVersion,
        };
      } else if (stepName === "initialize_tenant_data") {
        const initResult = await initializeTenantOperationalData(
          client,
          safeTenantId,
          validatedSchema,
        );
        stepDetails = {
          clinic_id: initResult.clinicId,
          main_branch_id: initResult.mainBranchId,
          owner_profile_id: initResult.ownerProfileId,
          owner_role_id: initResult.ownerRoleId,
        };
      } else if (stepName === "verify_tenant_schema") {
        const verification = await verifyTenantSchema(client, validatedSchema, {
          expectedVersion: appliedVersion,
          requireOperationalSeed: isInitialProvisionJob(job.job_type),
        });
        if (!verification.ok) {
          throw new Error(
            `Schema verification failed for "${validatedSchema}": ${verification.errors.join("; ")}`,
          );
        }
        stepDetails = {
          table_count: verification.tableCount,
          applied_version: verification.appliedVersion,
          checksum_matched: verification.checksumMatched,
          exposed_grants_count: verification.exposedGrantsCount,
        };
      } else if (stepName === "activate_tenant") {
        const tenantInfoRes = await client.query<{
          tenant_name: string;
          owner_user_id: string;
          status: string;
        }>(
          `UPDATE clinic_core."tenants"
              SET "status" = 'active'::clinic_core."TenantStatus",
                  "provisioning_status" = 'completed'::clinic_core."TenantProvisioningStatus",
                  "provisioned_at" = COALESCE("provisioned_at", CURRENT_TIMESTAMP),
                  "activated_at" = COALESCE("activated_at", CURRENT_TIMESTAMP),
                  "schema_version" = $2
            WHERE "id" = $1::uuid
            RETURNING "tenant_name", "owner_user_id", "status"::text AS status`,
          [safeTenantId, appliedVersion],
        );

        const activated = tenantInfoRes.rows[0];
        if (!activated) {
          throw new Error(`Failed to activate tenant ${safeTenantId}.`);
        }

        await client.query(
          `INSERT INTO clinic_core."tenant_onboarding_history" (
             "tenant_id", "event_type", "from_status", "to_status", "notes", "metadata"
           )
           VALUES ($1::uuid, 'TENANT_ACTIVATED', 'provisioning', 'active', $2, $3::jsonb)`,
          [
            safeTenantId,
            `Provisioned schema ${validatedSchema} at version ${appliedVersion}`,
            JSON.stringify({
              job_id: job.id,
              schema_name: validatedSchema,
              schema_version: appliedVersion,
            }),
          ],
        );

        await client.query(
          `INSERT INTO clinic_core."platform_audit_logs" (
             "tenant_id", "action", "entity_type", "entity_id", "new_values"
           )
           VALUES ($1::uuid, 'TENANT_PROVISIONING_COMPLETED', 'tenants', $1::uuid, $2::jsonb)`,
          [
            safeTenantId,
            JSON.stringify({
              job_id: job.id,
              schema_name: validatedSchema,
              schema_version: appliedVersion,
              job_type: job.job_type,
            }),
          ],
        );

        await notifyPlatformUsers(client, {
          tenantId: safeTenantId,
          includeOwnerUserId: activated.owner_user_id,
          title: `Clinic Provisioned: ${activated.tenant_name}`,
          body: `Schema "${validatedSchema}" passed verification and tenant is now active.`,
          category: "provisioning",
          priority: "normal",
          deepLink: "/app-owner/tenants",
        });

        stepDetails = {
          activated: true,
          schema_version: appliedVersion,
        };
      }

      await upsertJobStep(client, {
        jobId: job.id,
        stepName,
        stepOrder: activeStepOrder,
        status: "completed",
        durationMs: Date.now() - stepStartedAt,
        details: stepDetails,
      });
    }

    await client.query(
      `UPDATE clinic_core."provisioning_jobs"
          SET "status" = 'completed'::clinic_core."ProvisioningJobStatus",
              "completed_at" = CURRENT_TIMESTAMP,
              "locked_by" = NULL,
              "locked_at" = NULL,
              "last_error" = NULL
        WHERE "id" = $1::uuid`,
      [job.id],
    );

    return {
      claimed: true,
      jobId: job.id,
      tenantId: safeTenantId,
      schemaName: validatedSchema,
      jobType: job.job_type,
      status: "completed",
    };
  } catch (err) {
    const errorMessage = truncateError(err);

    if (activeStep) {
      await upsertJobStep(client, {
        jobId: job.id,
        stepName: activeStep,
        stepOrder: activeStepOrder,
        status: "failed",
        durationMs: Date.now() - stepStartedAt,
        errorMessage,
      }).catch(() => {});
    }

    const canRetry = job.attempt_count < job.max_attempts;

    if (canRetry) {
      await client.query(
        `UPDATE clinic_core."provisioning_jobs"
            SET "status" = 'queued'::clinic_core."ProvisioningJobStatus",
                "locked_by" = NULL,
                "locked_at" = NULL,
                "last_error" = $2
          WHERE "id" = $1::uuid`,
        [job.id, errorMessage],
      );

      if (isInitialProvisionJob(job.job_type)) {
        await client.query(
          `UPDATE clinic_core."tenants"
              SET "provisioning_status" = 'queued'::clinic_core."TenantProvisioningStatus"
            WHERE "id" = $1::uuid`,
          [safeTenantId],
        );
      }

      return {
        claimed: true,
        jobId: job.id,
        tenantId: safeTenantId,
        schemaName: validatedSchema,
        jobType: job.job_type,
        status: "requeued",
        error: errorMessage,
      };
    }

    await client.query(
      `UPDATE clinic_core."provisioning_jobs"
          SET "status" = 'failed'::clinic_core."ProvisioningJobStatus",
              "locked_by" = NULL,
              "locked_at" = NULL,
              "last_error" = $2
        WHERE "id" = $1::uuid`,
      [job.id, errorMessage],
    );

    if (isInitialProvisionJob(job.job_type)) {
      await client.query(
        `UPDATE clinic_core."tenants"
            SET "provisioning_status" = 'failed'::clinic_core."TenantProvisioningStatus"
          WHERE "id" = $1::uuid`,
        [safeTenantId],
      );
    }

    await client
      .query(
        `INSERT INTO clinic_core."platform_audit_logs" (
           "tenant_id", "action", "entity_type", "entity_id", "new_values"
         )
         VALUES ($1::uuid, 'TENANT_PROVISIONING_FAILED', 'provisioning_jobs', $2::uuid, $3::jsonb)`,
        [
          safeTenantId,
          job.id,
          JSON.stringify({
            schema_name: validatedSchema,
            job_type: job.job_type,
            attempt_count: job.attempt_count,
            max_attempts: job.max_attempts,
            failed_step: activeStep,
            error: errorMessage,
          }),
        ],
      )
      .catch(() => {});

    await notifyPlatformUsers(client, {
      tenantId: safeTenantId,
      title: `Provisioning Failed (${validatedSchema})`,
      body: `Job ${job.id} (${job.job_type}) failed at step "${activeStep ?? "unknown"}": ${errorMessage}`,
      category: "provisioning_error",
      priority: "high",
      deepLink: "/app-owner/tenants",
    }).catch(() => {});

    return {
      claimed: true,
      jobId: job.id,
      tenantId: safeTenantId,
      schemaName: validatedSchema,
      jobType: job.job_type,
      status: "failed",
      error: errorMessage,
    };
  }
}

/**
 * Atomically claim a specific queued provisioning job by ID using
 * PostgreSQL `FOR UPDATE SKIP LOCKED`.
 */
export async function claimProvisioningJobById(
  client: PoolClient,
  jobId: string,
  workerId: string,
): Promise<ClaimedProvisioningJob | null> {
  const safeJobId = assertUuid(jobId, "jobId");
  const res = await client.query<ClaimedProvisioningJob>(
    `WITH target_job AS (
       SELECT "id"
         FROM clinic_core."provisioning_jobs"
        WHERE "id" = $1::uuid
          AND "status" = 'queued'::clinic_core."ProvisioningJobStatus"
          AND "attempt_count" < "max_attempts"
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     UPDATE clinic_core."provisioning_jobs" pj
        SET "status" = 'running'::clinic_core."ProvisioningJobStatus",
            "locked_by" = $2,
            "locked_at" = CURRENT_TIMESTAMP,
            "started_at" = COALESCE(pj."started_at", CURRENT_TIMESTAMP),
            "attempt_count" = pj."attempt_count" + 1
       FROM target_job
      WHERE pj."id" = target_job."id"
      RETURNING pj."id", pj."tenant_id", pj."schema_name", pj."job_type",
                pj."status"::text AS status, pj."target_migration_version",
                pj."attempt_count", pj."max_attempts", pj."current_step",
                pj."locked_by"`,
    [safeJobId, workerId],
  );

  const job = res.rows[0] ?? null;
  if (!job) {
    return null;
  }

  if (isInitialProvisionJob(job.job_type)) {
    await client.query(
      `UPDATE clinic_core."tenants"
          SET "provisioning_status" = 'running'::clinic_core."TenantProvisioningStatus"
        WHERE "id" = $1::uuid`,
      [job.tenant_id],
    );
  }

  return job;
}

/**
 * Claim and execute a specific queued provisioning job on `DIRECT_URL`
 * immediately after approval, creation, or retry.
 */
export async function processProvisioningJobById(
  jobId: string,
  options: { readonly workerId?: string } = {},
): Promise<ProcessJobResult> {
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  const pool = getDirectAdminPool();
  const client = await pool.connect();

  try {
    const job = await claimProvisioningJobById(client, jobId, workerId);
    if (!job) {
      return { claimed: false };
    }
    return await executeProvisioningJob(client, job);
  } finally {
    client.release();
  }
}

/**
 * Claim and process at most one provisioning job on `DIRECT_URL`.
 */
export async function processNextProvisioningJob(
  options: { readonly workerId?: string; readonly staleLockMinutes?: number } = {},
): Promise<ProcessJobResult> {
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  const pool = getDirectAdminPool();
  const client = await pool.connect();

  try {
    const job = await claimNextProvisioningJob(
      client,
      workerId,
      options.staleLockMinutes ?? 15,
    );
    if (!job) {
      return { claimed: false };
    }
    return await executeProvisioningJob(client, job);
  } finally {
    client.release();
  }
}

/**
 * Drain up to `maxJobs` queued provisioning jobs sequentially on `DIRECT_URL`.
 */
export async function drainProvisioningQueue(
  options: {
    readonly maxJobs?: number;
    readonly workerId?: string;
    readonly staleLockMinutes?: number;
  } = {},
): Promise<DrainQueueResult> {
  const maxJobs = Math.min(Math.max(options.maxJobs ?? 10, 1), 100);
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;

  const jobs: ProcessJobResult[] = [];
  let completed = 0;
  let requeued = 0;
  let failed = 0;

  for (let i = 0; i < maxJobs; i += 1) {
    const result = await processNextProvisioningJob({
      workerId,
      staleLockMinutes: options.staleLockMinutes,
    });
    if (!result.claimed) {
      break;
    }

    jobs.push(result);
    if (result.status === "completed") completed += 1;
    else if (result.status === "requeued") requeued += 1;
    else if (result.status === "failed") failed += 1;
  }

  return {
    processed: jobs.length,
    completed,
    requeued,
    failed,
    jobs,
  };
}
