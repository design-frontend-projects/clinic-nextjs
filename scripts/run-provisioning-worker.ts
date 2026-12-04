import "dotenv/config";
import { getDirectAdminPool, getSharedPgPool } from "@/lib/db/pool";
import { drainProvisioningQueue } from "@/lib/provisioning/provisioning-worker";

function parseArgs(argv: readonly string[]): { readonly maxJobs: number } {
  if (argv.includes("--once")) {
    return { maxJobs: 1 };
  }

  const maxFlag = argv.find((arg) => arg.startsWith("--max="));
  if (maxFlag) {
    const parsed = Number.parseInt(maxFlag.slice("--max=".length), 10);
    if (!Number.isNaN(parsed) && parsed > 0) {
      return { maxJobs: parsed };
    }
  }

  return { maxJobs: 10 };
}

async function main() {
  const { maxJobs } = parseArgs(process.argv.slice(2));
  try {
    const result = await drainProvisioningQueue({ maxJobs });
    console.log(JSON.stringify(result, null, 2));
    if (result.failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await Promise.allSettled([
      getDirectAdminPool().end(),
      getSharedPgPool().end(),
    ]);
  }
}

main().catch((err) => {
  console.error("Provisioning worker error:", err);
  process.exit(1);
});
