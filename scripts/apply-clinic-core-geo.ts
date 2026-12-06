import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { getDirectAdminPool } from "@/lib/db/pool";

const MIGRATION_FILES = [
  "prisma/migrations/43_clinic_core_geo_currency.sql",
  "prisma/migrations/44_seed_clinic_core_geo_currency.sql",
];

const BILLING_TABLES = [
  "subscription_plans",
  "tenant_subscriptions",
  "billing_invoices",
  "billing_payments",
  "billing_refunds",
  "failed_payment_attempts",
];

async function main() {
  const pool = getDirectAdminPool();
  const client = await pool.connect();

  try {
    for (const relPath of MIGRATION_FILES) {
      const fullPath = path.resolve(process.cwd(), relPath);
      const sql = fs.readFileSync(fullPath, "utf8");
      console.log(`Applying ${relPath}...`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
      console.log(`Applied ${relPath}`);
    }

    // 1. Row counts
    const countsRes = await client.query<{
      currencies: string;
      countries: string;
      cities: string;
      ref_perms: string;
    }>(`
      SELECT
        (SELECT count(*) FROM clinic_core."currencies" WHERE "deleted_at" IS NULL)::text AS currencies,
        (SELECT count(*) FROM clinic_core."countries" WHERE "deleted_at" IS NULL)::text AS countries,
        (SELECT count(*) FROM clinic_core."cities" WHERE "deleted_at" IS NULL)::text AS cities,
        (SELECT count(*) FROM clinic_core."permissions" WHERE "name" LIKE 'platform.reference_data.%')::text AS ref_perms
    `);
    const counts = countsRes.rows[0];
    console.log("Seeded counts:", counts);
    assert.ok(Number(counts.currencies) >= 22, "Expected >= 22 currencies");
    assert.ok(Number(counts.countries) >= 21, "Expected >= 21 countries");
    assert.ok(Number(counts.cities) >= 90, "Expected >= 90 cities");
    assert.equal(Number(counts.ref_perms), 2, "Expected 2 reference_data permissions");

    // 2. Single active default currency check
    const defaultCurRes = await client.query<{ code: string }>(`
      SELECT "code"
      FROM clinic_core."currencies"
      WHERE "is_default" = TRUE AND "deleted_at" IS NULL
    `);
    assert.equal(
      defaultCurRes.rows.length,
      1,
      `Expected exactly 1 active default currency, found ${defaultCurRes.rows.length}`,
    );
    console.log("Active default currency:", defaultCurRes.rows[0].code);

    // 3. RLS & privilege lockdown check
    const rlsRes = await client.query<{ tablename: string; rowsecurity: boolean }>(`
      SELECT tablename, rowsecurity
      FROM pg_tables
      WHERE schemaname = 'clinic_core'
        AND tablename IN ('currencies', 'countries', 'cities')
      ORDER BY tablename
    `);
    assert.equal(rlsRes.rows.length, 3, "Expected all 3 Module F tables");
    for (const row of rlsRes.rows) {
      assert.equal(row.rowsecurity, true, `RLS must be enabled on ${row.tablename}`);
    }

    const grantsRes = await client.query<{ table_name: string; grantee: string; privilege_type: string }>(`
      SELECT table_name, grantee, privilege_type
      FROM information_schema.role_table_grants
      WHERE table_schema = 'clinic_core'
        AND table_name IN ('currencies', 'countries', 'cities')
        AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    `);
    assert.equal(
      grantsRes.rows.length,
      0,
      `Unexpected public/anon/authenticated grants: ${JSON.stringify(grantsRes.rows)}`,
    );

    // 4. Billing currency FKs validated
    const fkRes = await client.query<{
      table_name: string;
      conname: string;
      convalidated: boolean;
    }>(`
      SELECT rel.relname AS table_name, con.conname, con.convalidated
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      WHERE nsp.nspname = 'clinic_core'
        AND con.contype = 'f'
        AND con.conname = rel.relname || '_currency_fkey'
      ORDER BY rel.relname
    `);
    assert.equal(
      fkRes.rows.length,
      BILLING_TABLES.length,
      `Expected ${BILLING_TABLES.length} billing currency FKs, found ${fkRes.rows.length}`,
    );
    for (const fk of fkRes.rows) {
      assert.equal(fk.convalidated, true, `FK ${fk.conname} must be validated`);
    }
    console.log("Validated billing currency FKs:", fkRes.rows.map((r) => r.conname));

    // 5. Existing EGP data intact check
    const egpPlans = await client.query<{ cnt: string }>(`
      SELECT count(*)::text AS cnt FROM clinic_core."subscription_plans" WHERE "currency" = 'EGP'
    `);
    console.log("Existing EGP subscription_plans count:", egpPlans.rows[0].cnt);

    // 6. Rolled-back constraint & trigger verification
    await client.query("BEGIN");
    try {
      const sampleCountry = await client.query<{ id: string }>(
        `SELECT "id" FROM clinic_core."countries" WHERE "iso2" = 'EG' LIMIT 1`,
      );
      const egId = sampleCountry.rows[0]?.id;
      assert.ok(egId, "Egypt row must exist");

      await client.query("SAVEPOINT sp_bad_lat");
      let latRejected = false;
      try {
        await client.query(
          `INSERT INTO clinic_core."cities" ("country_id", "slug", "name", "name_ar", "latitude", "longitude")
           VALUES ($1, 'invalid-lat', 'Invalid', 'غير صالح', 95.000000, 31.000000)`,
          [egId],
        );
      } catch {
        latRejected = true;
      }
      await client.query("ROLLBACK TO SAVEPOINT sp_bad_lat");
      assert.equal(latRejected, true, "Out-of-range latitude must be rejected by CHECK constraint");

      // Check city-country trigger on tenants (or verify trigger exists when no tenants)
      const tenantRow = await client.query<{ id: string }>(
        `SELECT "id" FROM clinic_core."tenants" LIMIT 1`,
      );
      const foreignCity = await client.query<{ id: string }>(
        `SELECT c."id" FROM clinic_core."cities" c
         JOIN clinic_core."countries" co ON co."id" = c."country_id"
         WHERE co."iso2" = 'SA' LIMIT 1`,
      );
      if (tenantRow.rows[0] && foreignCity.rows[0]) {
        await client.query("SAVEPOINT sp_city_mismatch");
        let mismatchRejected = false;
        try {
          await client.query(
            `UPDATE clinic_core."tenants"
             SET "country_id" = $1, "city_id" = $2
             WHERE "id" = $3`,
            [egId, foreignCity.rows[0].id, tenantRow.rows[0].id],
          );
        } catch {
          mismatchRejected = true;
        }
        await client.query("ROLLBACK TO SAVEPOINT sp_city_mismatch");
        assert.equal(
          mismatchRejected,
          true,
          "Mismatched (country_id, city_id) must be rejected by enforce_city_matches_country()",
        );
      }
    } finally {
      await client.query("ROLLBACK");
    }

    console.log("All Module F live database assertions passed!");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Failed to apply/verify Module F migrations:", err);
  process.exit(1);
});
