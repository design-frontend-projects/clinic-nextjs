"use server";

import { requireTenantInfo } from "@/lib/auth";
import { getTenantDbBase } from "@/lib/db/tenant-context";
import { COLLECTION_BY_NAME } from "@/lib/offline/collection-registry";
import {
  pullChangesForClinic,
  pushChangesForClinic,
  type PullResult,
  type PushRow,
  type SyncCheckpoint,
} from "@/lib/offline/sync-server/pull-push";
import type { SyncDocType } from "@/lib/offline/schema";

function specOrThrow(collection: string) {
  const spec = COLLECTION_BY_NAME.get(collection);
  if (!spec) throw new Error(`Unknown sync collection: ${collection}`);
  return spec;
}

/**
 * @deprecated RXDB replication now calls `/api/sync/pull` directly for parallel execution.
 * Kept for backwards compatibility.
 */
export async function pullChanges(
  collection: string,
  checkpoint: SyncCheckpoint | null,
  batchSize: number,
): Promise<PullResult> {
  const spec = specOrThrow(collection);
  const tenant = await requireTenantInfo();
  return pullChangesForClinic(
    spec,
    tenant.clinicId,
    checkpoint,
    batchSize,
    getTenantDbBase(tenant.schemaName),
  );
}

/**
 * @deprecated RXDB replication now calls `/api/sync/push` directly for parallel execution.
 * Kept for backwards compatibility.
 */
export async function pushChanges(
  collection: string,
  rows: PushRow[],
): Promise<SyncDocType[]> {
  const spec = specOrThrow(collection);
  const tenant = await requireTenantInfo();
  return pushChangesForClinic(
    spec,
    tenant.clinicId,
    tenant.branchId ?? null,
    rows,
    getTenantDbBase(tenant.schemaName),
  );
}
