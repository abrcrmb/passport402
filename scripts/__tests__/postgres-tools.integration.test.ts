/**
 * Real Postgres integration tests for the app-role setup and overwrite restore tools.
 *
 * Runs inside CI (where CI=true and TEST_DATABASE_URL points at a disposable
 * local Postgres). Local runs can opt in with TEST_POSTGRES_TOOLS=1.
 * Creates a temporary database, writes only inside it, and drops it after.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { POSTGRES_SCHEMA } from "../../packages/sdk/src/postgres.ts";
import type { PgBackupFile } from "../lib/app-data.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TSX = join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim() ?? "";

function isLocalDatabaseUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

const RUN = Boolean(
  TEST_DATABASE_URL &&
    isLocalDatabaseUrl(TEST_DATABASE_URL) &&
    (process.env.CI === "true" || process.env.TEST_POSTGRES_TOOLS === "1"),
);

const APP_PASSWORD = `test-app-${randomBytes(8).toString("hex")}`;
const INVOICE_ID = "0x" + "11".repeat(32);

function runTool(script: string, args: string[], env: Record<string, string>) {
  return spawnSync(TSX, [join(ROOT, "scripts", script), ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
}

describe.skipIf(!RUN)("Postgres tools integration", () => {
  const dbName = `passport_tools_${process.pid}_${randomBytes(4).toString("hex")}`;
  let adminUrl = "";
  let tempUrl = "";
  let admin: Client | undefined;
  let tempAdmin: Client | undefined;
  let workdir = "";
  let backupPath = "";

  beforeAll(async () => {
    if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is required.");
    const adminParsed = new URL(TEST_DATABASE_URL);
    adminParsed.pathname = "/postgres";
    adminUrl = adminParsed.toString();
    const tempParsed = new URL(TEST_DATABASE_URL);
    tempParsed.pathname = `/${dbName}`;
    tempUrl = tempParsed.toString();

    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName}"`);
    tempAdmin = new Client({ connectionString: tempUrl });
    await tempAdmin.connect();
    await tempAdmin.query(POSTGRES_SCHEMA);
    await tempAdmin.query(
      `INSERT INTO public.invoices
        (id, resource, seller, price6, price7, status, created_at, proof_at, paid_at, served_at, base_tx, lz_guid, stellar_tx, served_payload)
       VALUES ($1, '/api/premium/latest-ledger', 'GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26',
         '250000', '2500000', 'served', 1800000000, 1800000010, 1800000020, 1800000030,
         $2, $3, $4, '{"network":"testnet"}')`,
      [INVOICE_ID, "0x" + "aa".repeat(32), "0x" + "bb".repeat(32), "cc".repeat(32)],
    );
    await tempAdmin.query(
      "INSERT INTO public.demo_runs (at, invoice_id, status) VALUES (1800000030, $1, 'ok')",
      [INVOICE_ID],
    );
    await tempAdmin.query(
      "INSERT INTO public.demo_ip_runs (ip_hash, at) VALUES ('ip-hash-test', 1800000030)",
    );
    await tempAdmin.query(
      "INSERT INTO public.kv (key, value) VALUES ('alpha', 'one'), ('rollback_guard', 'keep')",
    );

    workdir = mkdtempSync(join(tmpdir(), "passport402-postgres-tools-"));
    backupPath = join(workdir, "backup.json");
    const backupRun = runTool("pg-backup.ts", ["--out", backupPath], { DATABASE_URL: tempUrl });
    expect(backupRun.status, `${backupRun.stdout}\n${backupRun.stderr}`).toBe(0);
  }, 120_000);

  afterAll(async () => {
    await tempAdmin?.end().catch(() => undefined);
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => undefined);
      await admin.query("DROP ROLE IF EXISTS passport_app").catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  });

  it("creates the least-privilege role, denies schema creation, and is idempotent", async () => {
    const env = { DATABASE_URL: tempUrl, PASSPORT_APP_PASSWORD: APP_PASSWORD };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = runTool("setup-postgres-app-role.ts", [], env);
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(result.stdout).toContain(`[pg-app-role] OK role=passport_app database=${dbName}`);
      expect(result.stdout).toContain("tableCreateDenied=true schemaCreateDenied=true");
      expect(result.stdout).not.toContain(APP_PASSWORD);
      expect(result.stderr).not.toContain(APP_PASSWORD);
    }

    const appUrl = new URL(tempUrl);
    appUrl.username = "passport_app";
    appUrl.password = APP_PASSWORD;
    const app = new Client({ connectionString: appUrl.toString() });
    await app.connect();
    try {
      await expect(app.query("CREATE TABLE public.must_fail (id integer)")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(app.query("CREATE SCHEMA must_fail_schema")).rejects.toMatchObject({
        code: "42501",
      });
      const count = await app.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM public.invoices");
      expect(count.rows[0]?.n).toBe("1");
    } finally {
      await app.end().catch(() => undefined);
    }

    const catalog = await tempAdmin!.query<{
      can_login: boolean;
      superuser: boolean;
      create_db: boolean;
      create_role: boolean;
      replication: boolean;
      bypass_rls: boolean;
    }>(
      `SELECT rolcanlogin AS can_login, rolsuper AS superuser, rolcreatedb AS create_db,
              rolcreaterole AS create_role, rolreplication AS replication, rolbypassrls AS bypass_rls
       FROM pg_roles WHERE rolname = 'passport_app'`,
    );
    expect(catalog.rows[0]).toEqual({
      can_login: true,
      superuser: false,
      create_db: false,
      create_role: false,
      replication: false,
      bypass_rls: false,
    });
  }, 120_000);

  it("requires --replace and rejects invalid backups without changing data", async () => {
    await tempAdmin!.query("UPDATE public.kv SET value = 'changed' WHERE key = 'alpha'");
    const noReplace = runTool("pg-overwrite-restore.ts", ["--backup", backupPath], {
      DATABASE_URL: tempUrl,
    });
    expect(noReplace.status).not.toBe(0);
    expect(`${noReplace.stdout}\n${noReplace.stderr}`).toContain("--replace is required");

    const badPath = join(workdir, "bad.json");
    writeFileSync(badPath, JSON.stringify({ testnetOnly: false }));
    const bad = runTool("pg-overwrite-restore.ts", ["--backup", badPath, "--replace"], {
      DATABASE_URL: tempUrl,
    });
    expect(bad.status).not.toBe(0);
    expect(`${bad.stdout}\n${bad.stderr}`).toContain("Backup is invalid");

    const row = await tempAdmin!.query<{ value: string }>(
      "SELECT value FROM public.kv WHERE key = 'alpha'",
    );
    expect(row.rows[0]?.value).toBe("changed");
  }, 120_000);

  it("overwrites the public app tables and verifies the backup digests", async () => {
    await tempAdmin!.query("INSERT INTO public.kv (key, value) VALUES ('extra', 'remove-me')");
    const result = runTool("pg-overwrite-restore.ts", ["--backup", backupPath, "--replace"], {
      DATABASE_URL: tempUrl,
    });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("PRECHECK OK");
    expect(result.stdout).toContain("schema=public");
    expect(result.stdout).toContain("appReadCheck=ok");

    const postPath = join(workdir, "post.json");
    const backup = runTool("pg-backup.ts", ["--out", postPath], { DATABASE_URL: tempUrl });
    expect(backup.status, `${backup.stdout}\n${backup.stderr}`).toBe(0);
    const expected = JSON.parse(readFileSync(backupPath, "utf8")) as PgBackupFile;
    const actual = JSON.parse(readFileSync(postPath, "utf8")) as PgBackupFile;
    for (const table of Object.keys(expected.tables) as (keyof PgBackupFile["tables"])[]) {
      expect(actual.tables[table].rowCount).toBe(expected.tables[table].rowCount);
      expect(actual.tables[table].sha256).toBe(expected.tables[table].sha256);
    }
    const extra = await tempAdmin!.query("SELECT 1 FROM public.kv WHERE key = 'extra'");
    expect(extra.rowCount).toBe(0);
    const seq = await tempAdmin!.query<{ last_value: string; max: string }>(
      "SELECT last_value::text, (SELECT MAX(id)::text FROM public.demo_runs) AS max FROM public.demo_runs_id_seq",
    );
    expect(seq.rows[0]).toEqual({ last_value: "1", max: "1" });
  }, 120_000);

  it("rolls back the public overwrite when an insert fails inside the transaction", async () => {
    await tempAdmin!.query("UPDATE public.kv SET value = 'rollback-state' WHERE key = 'alpha'");
    await tempAdmin!.query("INSERT INTO public.kv (key, value) VALUES ('extra', 'keep')");
    await tempAdmin!.query(
      `CREATE OR REPLACE FUNCTION public.reject_test_row() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.key = 'rollback_guard' THEN RAISE EXCEPTION 'forced test failure'; END IF;
         RETURN NEW;
       END; $$`,
    );
    await tempAdmin!.query(
      "CREATE TRIGGER reject_test_row_trigger BEFORE INSERT ON public.kv FOR EACH ROW EXECUTE FUNCTION public.reject_test_row()",
    );
    try {
      const result = runTool("pg-overwrite-restore.ts", ["--backup", backupPath, "--replace"], {
        DATABASE_URL: tempUrl,
      });
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain("forced test failure");
      const rows = await tempAdmin!.query<{ key: string; value: string }>(
        "SELECT key, value FROM public.kv ORDER BY key",
      );
      expect(rows.rows).toEqual([
        { key: "alpha", value: "rollback-state" },
        { key: "extra", value: "keep" },
        { key: "rollback_guard", value: "keep" },
      ]);
    } finally {
      await tempAdmin!.query("DROP TRIGGER IF EXISTS reject_test_row_trigger ON public.kv").catch(() => undefined);
      await tempAdmin!.query("DROP FUNCTION IF EXISTS public.reject_test_row()").catch(() => undefined);
    }
  }, 120_000);
});
