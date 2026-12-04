import { createHash, timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSupabaseSession } from "@/lib/auth";
import { prismaCore } from "@/lib/db/core-prisma";
import { drainProvisioningQueue } from "@/lib/provisioning/provisioning-worker";

export const dynamic = "force-dynamic";

const runWorkerBodySchema = z
  .object({
    maxJobs: z.number().int().min(1).max(50).optional(),
  })
  .optional();

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function hasValidWorkerSecret(request: NextRequest): boolean {
  const configuredSecret =
    process.env.PROVISIONING_WORKER_SECRET?.trim() ||
    process.env.CRON_SECRET?.trim() ||
    "";
  if (!configuredSecret) {
    return false;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader) {
    return false;
  }

  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return false;
  }

  const presented = match[1].trim();
  if (!presented) {
    return false;
  }

  return timingSafeEqual(
    sha256Digest(presented),
    sha256Digest(configuredSecret),
  );
}

/**
 * Protected provisioning worker endpoint triggered by cron schedulers (Bearer
 * `PROVISIONING_WORKER_SECRET` / `CRON_SECRET`) or an authenticated active
 * platform administrator.
 */
export async function POST(request: NextRequest) {
  const secretAuthorized = hasValidWorkerSecret(request);

  if (!secretAuthorized) {
    const session = await getSupabaseSession();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const coreUser = await prismaCore.users.findUnique({
      where: { auth_user_id: session.user.id },
      select: { is_platform_admin: true, status: true },
    });

    if (
      !coreUser ||
      !coreUser.is_platform_admin ||
      coreUser.status !== "active"
    ) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
  }

  let rawBody: unknown = undefined;
  const contentLength = request.headers.get("content-length");
  if (contentLength !== "0") {
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return NextResponse.json(
          { error: "Invalid JSON request body" },
          { status: 400 },
        );
      }
    }
  }

  const parsed = runWorkerBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid payload" },
      { status: 400 },
    );
  }

  try {
    const result = await drainProvisioningQueue({
      maxJobs: parsed.data?.maxJobs,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error("[provisioning/run] Failed to drain queue:", error);
    return NextResponse.json(
      { error: "Provisioning worker failed" },
      { status: 500 },
    );
  }
}
