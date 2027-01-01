#!/usr/bin/env tsx
/**
 * Create or update the least-privilege Postgres role passport_app and its grants.
 *
 * Testnet only. Run with the Postgres owner connection in DATABASE_URL and the
 * app role password in PASSPORT_APP_PASSWORD. The script is idempotent:
 * - creates the role or updates its password and attributes;
 * - resets grants to the documented DML-only set;
 * - verifies role attributes and privileges from the catalog;
 * - connects as passport_app and checks that CREATE TABLE in public and
 *   CREATE SCHEMA are denied with PostgreSQL error code 42501.
 *
 * Password and connection URL values are never printed.
 *
 * Usage:
 *   DATABASE_URL=<owner-url> PASSPORT_APP_PASSWORD=<password> npm run pg:setup-app-role
 */
import { Client } from "pg";
import {
  APP_ROLE,
  APP_ROLE_PRIVILEGE_SQL,
  APP_ROLE_TABLES,
  appRoleAccountStatements,
  appRoleConnectionString,
  appRoleSetupStatements,
  checkSchemaCreateDenied,
  redactSecret,
  validateAppRolePrivileges,
  type AppRolePrivilegeRow,
} from "./lib/app-role.ts";

function parseArgs(argv: string[]): { help: boolean } {
  const result = { help: false };
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") result.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: DATABASE_URL=<owner-url> PASSPORT_APP_PASSWORD=<password> tsx scripts/setup-postgres-app-role.ts",
    );
    return;
  }
  const adminUrl = (process.env.DATABASE_URL ?? "").trim();
  if (!adminUrl) throw new Error("DATABASE_URL (owner connection) is required.");
  const password = process.env.PASSPORT_APP_PASSWORD ?? "";
  if (!password) throw new Error("PASSPORT_APP_PASSWORD is required.");

  const admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 20_000 });
  await admin.connect();
  try {
    const current = await admin.query<{ db: string }>("SELECT current_database() AS db");
    const databaseName = current.rows[0]?.db;
    if (!databaseName) throw new Error("Could not read the current database name.");

    const schema = await admin.query<{ ready: boolean }>(
      `SELECT to_regclass('public.invoices') IS NOT NULL
        AND to_regclass('public.idx_invoices_created') IS NOT NULL
        AND to_regclass('public.demo_runs') IS NOT NULL
        AND to_regclass('public.demo_runs_id_seq') IS NOT NULL
        AND to_regclass('public.kv') IS NOT NULL
        AND to_regclass('public.demo_ip_runs') IS NOT NULL
        AND to_regclass('public.idx_demo_ip_runs') IS NOT NULL
        AND to_regclass('public.db_locks') IS NOT NULL AS ready`,
    );
    if (schema.rows[0]?.ready !== true) {
      throw new Error(
        "Required app tables, indexes or sequence are missing in schema public. Run the schema or migration as the owner first.",
      );
    }

    const databaseIdentResult = await admin.query<{ ident: string }>("SELECT quote_ident($1::text) AS ident", [databaseName]);
    const passwordLiteralResult = await admin.query<{ literal: string }>("SELECT quote_literal($1::text) AS literal", [password]);
    const databaseIdent = databaseIdentResult.rows[0]?.ident;
    const passwordLiteral = passwordLiteralResult.rows[0]?.literal;
    if (!databaseIdent || !passwordLiteral) throw new Error("Could not format setup statements.");

    const roleExists = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [APP_ROLE])).rowCount === 1;
    const statements = [
      ...appRoleAccountStatements(passwordLiteral, roleExists),
      ...appRoleSetupStatements(databaseIdent),
    ];

    await admin.query("BEGIN");
    try {
      for (const statement of statements) await admin.query(statement);
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK").catch(() => undefined);
      throw error;
    }

    const privilegeRows = await admin.query<AppRolePrivilegeRow>(APP_ROLE_PRIVILEGE_SQL, [
      APP_ROLE,
      [...APP_ROLE_TABLES],
    ]);
    const errors = validateAppRolePrivileges(privilegeRows.rows[0]);
    if (errors.length > 0) throw new Error(`Privilege check failed: ${errors.join("; ")}`);

    const app = new Client({
      connectionString: appRoleConnectionString(adminUrl, password),
      connectionTimeoutMillis: 20_000,
    });
    await app.connect();
    try {
      const check = await checkSchemaCreateDenied(app);
      if (!check.denied) {
        throw new Error(
          `Schema creation was not denied for ${APP_ROLE} (tableCreateDenied=${check.tableCreateDenied}, schemaCreateDenied=${check.schemaCreateDenied}).`,
        );
      }
    } finally {
      await app.end().catch(() => undefined);
    }

    console.log(
      `[pg-app-role] OK role=${APP_ROLE} database=${databaseName} tableCreateDenied=true schemaCreateDenied=true`,
    );
  } finally {
    await admin.end().catch(() => undefined);
  }
}

main().catch((error) => {
  const message = redactSecret(error instanceof Error ? error.message : String(error), process.env.PASSPORT_APP_PASSWORD ?? "");
  console.error(`[pg-app-role] FAIL: ${message}`);
  process.exitCode = 1;
});
