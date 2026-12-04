import "dotenv/config";
import { getDirectAdminPool } from "@/lib/db/pool";
import { migrateLegacyTenantFromPublic } from "@/lib/provisioning/legacy-tenant-migrator";

async function main() {
  const pool = getDirectAdminPool();
  const client = await pool.connect();
  try {
    const res = await client.query<{ id: string; tenant_name: string }>(
      `SELECT id, tenant_name
         FROM clinic_core."tenants"
        WHERE "provisioning_status" <> 'completed'::clinic_core."TenantProvisioningStatus"
        ORDER BY created_at ASC`,
    );

    if (res.rows.length === 0) {
      console.log("All tenants in clinic_core.tenants are already provisioned.");
      return;
    }

    console.log(`Migrating ${res.rows.length} tenant(s) into isolated schemas...`);
    for (const row of res.rows) {
      const summary = await migrateLegacyTenantFromPublic(client, row.id);
      console.log(
        `[OK] ${summary.tenantName} (${summary.tenantId}) -> ${summary.schemaName} ` +
          `(${summary.clinicCount} clinic(s), ${summary.verifiedTables} tables verified, ${summary.totalCopiedRows} rows copied)`,
      );
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Live tenant migration failed:", err);
  process.exit(1);
});
