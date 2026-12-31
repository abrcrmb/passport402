import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs helpers have no type declarations
import {
  BACKUP_FILES,
  buildManifest,
  expectedBackupPaths,
  inspectSqliteFile,
  isSnapshotId,
  listSnapshotIdsFromTree,
  requireEnv,
  selectSnapshotsToPrune,
  snapshotAgeErrors,
  snapshotIdForDate,
  validateManifest,
  volumeForFile,
} from "../lib/backup-store.mjs";

const tempDirs: string[] = [];

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "backup-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function manifestFor(paths = expectedBackupPaths()) {
  return buildManifest({
    snapshotId: "20261231T031700Z",
    createdAt: "2026-12-31T03:17:00.000Z",
    files: paths.map((path: string) => ({
      path,
      volume: path.startsWith("web/") ? "web-volume" : "ntfy-volume",
      remotePath: `/${path.split("/")[1]}`,
      bytes: 100,
      sha256: "a".repeat(64),
      sqlite: { integrityCheck: "ok", tables: { invoices: 1 } },
    })),
  });
}

describe("volume backup manifest and retention", () => {
  it("builds UTC snapshot IDs and validates snapshot paths", () => {
    expect(snapshotIdForDate(new Date("2026-12-31T03:17:05.000Z"))).toBe("20261231T031705Z");
    expect(isSnapshotId("20261231T031705Z")).toBe(true);
    expect(isSnapshotId("../20261231T031705Z")).toBe(false);
    expect(listSnapshotIdsFromTree([
      { path: "snapshots/20261230T031700Z/manifest.json" },
      { path: "snapshots/20261231T031700Z/web/passport.db" },
      { path: "README.md" },
    ])).toEqual(["20261230T031700Z", "20261231T031700Z"]);
  });

  it("prunes old snapshots and keeps the newest count", () => {
    const existing = ["20261228T031700Z", "20261229T031700Z", "20261230T031700Z"];
    expect(selectSnapshotsToPrune(existing, "20261231T031700Z", 2)).toEqual([
      "20261228T031700Z",
      "20261229T031700Z",
    ]);
    expect(selectSnapshotsToPrune(existing, "20261231T031700Z", 14)).toEqual([]);
    expect(() => selectSnapshotsToPrune(existing, "20261231T031700Z", 0)).toThrow(/positive integer/);
  });

  it("accepts a complete testnet manifest and rejects bad or public-like data", () => {
    const manifest = manifestFor();
    expect(validateManifest(manifest, manifest.snapshotId)).toEqual([]);
    expect(validateManifest({ ...manifest, testnetOnly: false }, manifest.snapshotId).join(" ")).toContain(
      "testnetOnly",
    );
    expect(validateManifest({ ...manifest, snapshotId: "20261230T031700Z" }, manifest.snapshotId).join(" ")).toContain(
      "does not match",
    );
    const missing = { ...manifest, files: manifest.files.slice(1) };
    expect(validateManifest(missing, manifest.snapshotId).join(" ")).toContain("missing file");
    const badHash = {
      ...manifest,
      files: manifest.files.map((file: { path: string }, index: number) =>
        index === 0 ? { ...file, sha256: "not-a-hash" } : file,
      ),
    };
    expect(validateManifest(badHash, manifest.snapshotId).join(" ")).toContain("sha256");
    const badIntegrity = {
      ...manifest,
      files: manifest.files.map((file: { path: string }, index: number) =>
        index === 0 ? { ...file, sqlite: { integrityCheck: "corrupt", tables: {} } } : file,
      ),
    };
    expect(validateManifest(badIntegrity, manifest.snapshotId).join(" ")).toContain("integrityCheck");
  });

  it("checks backup freshness and required environment names", () => {
    const now = Date.parse("2026-12-31T12:00:00.000Z");
    expect(snapshotAgeErrors("2026-12-31T03:17:00.000Z", now, 36)).toEqual([]);
    expect(snapshotAgeErrors("2026-12-28T03:17:00.000Z", now, 36).join(" ")).toContain("stale");
    expect(snapshotAgeErrors("2026-12-31T15:00:00.000Z", now, 36).join(" ")).toContain("future");
    expect(() => requireEnv({ BACKUP_REPO: "a/b" }, ["BACKUP_REPO", "BACKUP_REPO_TOKEN"])).toThrow(
      /BACKUP_REPO_TOKEN/,
    );
    expect(volumeForFile(BACKUP_FILES[0], {})).toBe("web-volume");
    expect(volumeForFile(BACKUP_FILES[1], { BACKUP_NTFY_VOLUME: "ntfy-backup" })).toBe("ntfy-backup");
  });
});

describe("SQLite backup inspection", () => {
  it("accepts valid web and ntfy-shaped databases", () => {
    const dir = tempDir();
    const webPath = join(dir, "passport.db");
    const web = new DatabaseSync(webPath);
    web.exec(`
      CREATE TABLE invoices (id TEXT PRIMARY KEY, resource TEXT, seller TEXT, price6 TEXT, price7 TEXT,
        status TEXT, created_at INTEGER, proof_at INTEGER, paid_at INTEGER, served_at INTEGER,
        base_tx TEXT, lz_guid TEXT, stellar_tx TEXT, served_payload TEXT);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE demo_runs (id INTEGER PRIMARY KEY, at INTEGER, invoice_id TEXT, status TEXT, error TEXT);
      INSERT INTO invoices (id, resource, seller, price6, price7, status, created_at)
        VALUES ('0x1', '/api/x', 'seller', '250000', '2500000', 'served', 1);
    `);
    web.close();
    const webResult = inspectSqliteFile(webPath, BACKUP_FILES[0]);
    expect(webResult.errors).toEqual([]);
    expect(webResult.integrityCheck).toBe("ok");
    expect(webResult.tables.invoices).toBe(1);
    expect(webResult.columns.invoices).toContain("served_payload");

    const authPath = join(dir, "auth.db");
    const auth = new DatabaseSync(authPath);
    auth.exec(`
      CREATE TABLE user (id INTEGER PRIMARY KEY, username TEXT);
      CREATE TABLE user_access (user_id INTEGER, topic TEXT);
      CREATE TABLE user_token (token TEXT);
      INSERT INTO user (id, username) VALUES (1, 'monitor');
    `);
    auth.close();
    expect(inspectSqliteFile(authPath, BACKUP_FILES[1]).errors).toEqual([]);
  });

  it("reports missing tables, missing columns and corrupt files", () => {
    const dir = tempDir();
    const emptyPath = join(dir, "empty.db");
    new DatabaseSync(emptyPath).close();
    const emptyResult = inspectSqliteFile(emptyPath, BACKUP_FILES[0]);
    expect(emptyResult.errors.join(" ")).toContain("required table invoices is missing");

    const authPath = join(dir, "auth.db");
    const auth = new DatabaseSync(authPath);
    auth.exec("CREATE TABLE user (id INTEGER);");
    auth.close();
    const authResult = inspectSqliteFile(authPath, BACKUP_FILES[1]);
    expect(authResult.errors.join(" ")).toContain("table user_access is missing");

    const badPath = join(dir, "bad.db");
    writeFileSync(badPath, "this is not a sqlite database");
    const badResult = inspectSqliteFile(badPath, BACKUP_FILES[0]);
    expect(badResult.errors.length).toBeGreaterThan(0);
    expect(badResult.integrityCheck).not.toBe("ok");
  });
});
