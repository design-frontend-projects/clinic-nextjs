import "dotenv/config";
import { getDirectAdminPool, getSharedPgPool } from "@/lib/db/pool";
import { upgradeAllProvisionedTenants } from "@/lib/provisioning/tenant-migration-runner";

function parseArgs(argv: readonly string[]): {
  readonly dryRun: boolean;
  readonly targetVersion?: string;
  readonly tenantIds?: readonly string[];
} {
  const dryRun = argv.includes("--dry-run");
  const versionFlag = argv.find((arg) => arg.startsWith("--version="));
  const tenantFlags = argv
    .filter((arg) => arg.startsWith("--tenant="))
    .map((arg) => arg.slice("--tenant=".length).trim())
    .filter((id) => id.length > 0);

  return {
    dryRun,
    targetVersion: versionFlag
      ? versionFlag.slice("--version=".length).trim()
      : undefined,
    tenantIds: tenantFlags.length > 0 ? tenantFlags : undefined,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  try {
    const report = await upgradeAllProvisionedTenants(options);
    console.log(JSON.stringify(report, null, 2));
    if (report.failed > 0) {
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
  console.error("Fleet tenant migration error:", err);
  process.exit(1);
});
