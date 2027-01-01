import { describe, expect, it } from "vitest";
import {
  APP_TABLES,
  buildPgBackup,
  buildPgOffsiteManifest,
  validatePgOffsiteManifest,
} from "../lib/app-data.ts";

// @ts-expect-error plain .mjs helpers have no type declarations
import { listSnapshotIdsFromTree } from "../lib/backup-store.mjs";
// @ts-expect-error plain .mjs helpers have no type declarations
import { parseTunnelConnection } from "../run-with-pg-tunnel.mjs";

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

describe("Postgres offsite backup manifest", () => {
  it("builds a valid testnet-only manifest and rejects tampering", () => {
    const backup = buildPgBackup(rows, new Date("2026-12-31T12:00:00.000Z"));
    const manifest = buildPgOffsiteManifest({
      snapshotId: "20261231T120000Z",
      backup,
      bytes: 1234,
      sha256: "d".repeat(64),
    });
    expect(validatePgOffsiteManifest(manifest, backup)).toEqual([]);
    expect(Object.keys(manifest.backup.tables)).toEqual([...APP_TABLES]);

    expect(validatePgOffsiteManifest({ ...manifest, testnetOnly: false }, backup).join(" ")).toContain(
      "testnetOnly",
    );
    expect(validatePgOffsiteManifest({ ...manifest, source: "sqlite" }, backup).join(" ")).toContain("source");
    expect(validatePgOffsiteManifest({ ...manifest, snapshotId: "../bad" }, backup).join(" ")).toContain(
      "snapshotId",
    );
    const badHash = {
      ...manifest,
      backup: { ...manifest.backup, sha256: "not-a-hash" },
    };
    expect(validatePgOffsiteManifest(badHash, backup).join(" ")).toContain("sha256");
    const badCount = {
      ...manifest,
      backup: {
        ...manifest.backup,
        tables: { ...manifest.backup.tables, kv: { ...manifest.backup.tables.kv, rowCount: 2 } },
      },
    };
    expect(validatePgOffsiteManifest(badCount, backup).join(" ")).toContain("rowCount");
    const encrypted = buildPgOffsiteManifest({
      snapshotId: "20261231T120000Z",
      backup,
      bytes: 1234,
      sha256: "d".repeat(64),
      encrypted: true,
    });
    expect(encrypted.encrypted).toBe(true);
    expect(validatePgOffsiteManifest(encrypted, backup)).toEqual([]);
    expect(validatePgOffsiteManifest({ ...encrypted, encrypted: false }, backup).join(" ")).toContain(
      "encrypted",
    );
  });

  it("lists Postgres snapshot IDs without mixing them with volume snapshots", () => {
    const entries = [
      { path: "snapshots/20261230T031700Z/manifest.json" },
      { path: "pg-snapshots/20261230T034700Z/manifest.json" },
      { path: "pg-snapshots/20261231T034700Z/backup.json" },
      { path: "pg-snapshots/not-a-snapshot/manifest.json" },
    ];
    expect(listSnapshotIdsFromTree(entries, "pg-snapshots")).toEqual([
      "20261230T034700Z",
      "20261231T034700Z",
    ]);
    expect(listSnapshotIdsFromTree(entries)).toEqual(["20261230T031700Z"]);
  });
});

describe("Postgres tunnel connection parser", () => {
  it("reads the local URL and masks nothing in the returned value", () => {
    const output = [
      "Tunnel open. Point an external client at:",
      "  Host:     127.0.0.1",
      "  Port:     49152",
      "  User:     postgres",
      "  Password: secret",
      "  Database: railway",
      "  URL:      postgres://postgres:secret@127.0.0.1:49152/railway",
    ].join("\n");
    const url = parseTunnelConnection(output);
    expect(url).toContain("127.0.0.1:49152");
    expect(url).toContain("postgres:secret@");
  });

  it("rejects non-local tunnel URLs and incomplete output", () => {
    expect(() => parseTunnelConnection("  URL: postgres://user:pass@db.example.com:5432/db")).toThrow(
      /local machine/,
    );
    expect(() => parseTunnelConnection("Tunnel open.")).toThrow(/connection details/);
  });
});
