import { describe, expect, it } from "vitest";
import {
  APP_TABLES,
  buildPgBackup,
  canonicalDigest,
  normalizeAndSortRows,
  normalizeRow,
  scopedDatabaseUrl,
  validatePgBackup,
} from "../lib/app-data.ts";

const rows = {
  invoices: [
    {
      id: "0x" + "11".repeat(32),
      resource: "/api/premium/asset-report",
      seller: "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
      price6: "250000",
      price7: "2500000",
      status: "served",
      created_at: 1_800_000_000,
      proof_at: 1_800_000_010,
      paid_at: 1_800_000_020,
      served_at: 1_800_000_030,
      base_tx: "0x" + "aa".repeat(32),
      lz_guid: "0x" + "bb".repeat(32),
      stellar_tx: "cc".repeat(32),
      served_payload: '{"ok":true}',
    },
  ],
  demo_runs: [{ id: 7, at: 1_800_000_000, invoice_id: null, status: "served", error: null }],
  demo_ip_runs: [{ ip_hash: "abc123", at: 1_800_000_000 }],
  kv: [{ key: "retry_budget", value: '{"day":"2026-12-31","attempts":0,"spentStroops":"0"}' }],
};

describe("Postgres migration data helpers", () => {
  it("normalizes SQLite numbers and Postgres BIGINT strings to the same digest", () => {
    const sqliteRow = normalizeRow("invoices", rows.invoices[0]!);
    expect(sqliteRow.created_at).toBe("1800000000");
    expect(sqliteRow.proof_at).toBe("1800000010");
    expect(sqliteRow.seller).toContain("GD6VVZJ");

    const fromPostgres = { ...rows.invoices[0]!, created_at: "1800000000", served_at: "1800000030" };
    expect(canonicalDigest("invoices", [rows.invoices[0]!])).toBe(canonicalDigest("invoices", [fromPostgres]));
    expect(normalizeAndSortRows("invoices", [fromPostgres])[0]!.served_at).toBe("1800000030");
  });

  it("sorts canonical rows so SQLite and Postgres collation order does not matter", () => {
    const a = { id: "0x" + "11".repeat(32), at: "2" };
    const b = { id: "0x" + "22".repeat(32), at: "1" };
    expect(canonicalDigest("demo_ip_runs", [a, b])).toBe(canonicalDigest("demo_ip_runs", [b, a]));
    expect(normalizeAndSortRows("demo_ip_runs", [a, b]).length).toBe(2);
  });

  it("rejects invalid integer columns", () => {
    expect(() => normalizeRow("demo_runs", { ...rows.demo_runs[0], id: 1.5 })).toThrow(/non-integer/);
    expect(() => normalizeRow("demo_runs", { ...rows.demo_runs[0], id: "abc" })).toThrow(/invalid integer/);
    expect(() => normalizeRow("demo_runs", { ...rows.demo_runs[0], id: null })).not.toThrow();
  });

  it("builds a valid testnet backup manifest and rejects tampering", () => {
    const backup = buildPgBackup(rows, new Date("2026-12-31T12:00:00.000Z"));
    expect(validatePgBackup(backup)).toEqual([]);
    expect(Object.keys(backup.tables)).toEqual([...APP_TABLES]);
    expect(backup.tables.invoices.rowCount).toBe(1);
    expect(backup.tables.demo_runs.rows[0]!.id).toBe("7");

    expect(validatePgBackup({ ...backup, testnetOnly: false }).join(" ")).toContain("testnetOnly");
    expect(validatePgBackup({ ...backup, source: "sqlite" }).join(" ")).toContain("source");
    expect(validatePgBackup({ ...backup, dbLocksMigrated: true }).join(" ")).toContain("dbLocksMigrated");
    const badCount = {
      ...backup,
      tables: { ...backup.tables, kv: { ...backup.tables.kv, rowCount: 2 } },
    };
    expect(validatePgBackup(badCount).join(" ")).toContain("rowCount");
    const badRows = {
      ...backup,
      tables: {
        ...backup.tables,
        kv: { ...backup.tables.kv, rows: [{ key: "x", value: "changed" }] },
      },
    };
    expect(validatePgBackup(badRows).join(" ")).toContain("digest");
    const missing = { ...backup, tables: { ...backup.tables, demo_ip_runs: undefined } };
    expect(validatePgBackup(missing).join(" ")).toContain("missing table demo_ip_runs");
  });

  it("builds a scoped Postgres URL with a validated schema name", () => {
    const url = scopedDatabaseUrl("postgres://user:pass@localhost:5432/db?sslmode=disable", "restore_check_1");
    expect(url).toContain("search_path%3Drestore_check_1");
    expect(() => scopedDatabaseUrl("postgres://user:pass@localhost:5432/db", "Bad-Name")).toThrow(/not safe/);
  });
});
