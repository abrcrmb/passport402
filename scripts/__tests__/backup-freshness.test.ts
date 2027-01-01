import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildPgBackup,
  buildPgOffsiteManifest,
  type PgBackupFile,
} from "../lib/app-data.ts";
import { evaluateBackupFreshness, buildFreshnessAlertPayload } from "../backup-freshness-alert.ts";

const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const SNAPSHOT_ID = "20270101T090000Z";
const rows = {
  invoices: [],
  demo_runs: [],
  demo_ip_runs: [],
  kv: [{ key: "k", value: "v" }],
};

function fixture() {
  const backup: PgBackupFile = buildPgBackup(rows, new Date("2027-01-01T09:00:00.000Z"));
  const backupBytes = Buffer.from(`${JSON.stringify(backup)}\n`, "utf8");
  const manifest = buildPgOffsiteManifest({
    snapshotId: SNAPSHOT_ID,
    backup,
    bytes: backupBytes.length,
    sha256: createHash("sha256").update(backupBytes).digest("hex"),
  });
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest)}\n`, "utf8");
  return { backup, manifest, manifestBytes, backupBytes };
}

describe("backup freshness alert", () => {
  it("passes for a fresh, valid snapshot", () => {
    const { backup, manifest, manifestBytes, backupBytes } = fixture();
    const result = evaluateBackupFreshness({
      snapshotId: SNAPSHOT_ID,
      manifest,
      backup,
      manifestBytes,
      backupBytes,
      nowMs: NOW,
      maxAgeHours: 14,
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.stale).toBe(false);
    expect(result.ageHours).toBe(3);
    expect(result.counts?.kv).toBe(1);
  });

  it("reports stale, future and tampered snapshots", () => {
    const { backup, manifest, manifestBytes, backupBytes } = fixture();
    const stale = evaluateBackupFreshness({
      snapshotId: SNAPSHOT_ID,
      manifest,
      backup,
      manifestBytes,
      backupBytes,
      nowMs: NOW + 30 * 3_600_000,
      maxAgeHours: 14,
    });
    expect(stale.ok).toBe(false);
    expect(stale.stale).toBe(true);
    expect(stale.errors.join(" ")).toContain("stale");

    const future = evaluateBackupFreshness({
      snapshotId: SNAPSHOT_ID,
      manifest,
      backup,
      manifestBytes,
      backupBytes,
      nowMs: NOW - 10 * 3_600_000,
      maxAgeHours: 14,
    });
    expect(future.errors.join(" ")).toContain("future");

    const tampered = evaluateBackupFreshness({
      snapshotId: SNAPSHOT_ID,
      manifest,
      backup,
      manifestBytes,
      backupBytes: Buffer.from(backupBytes.toString("utf8") + " ", "utf8"),
      nowMs: NOW,
      maxAgeHours: 14,
    });
    expect(tampered.ok).toBe(false);
    expect(tampered.errors.join(" ")).toContain("does not match manifest");
  });

  it("builds an alert payload with issue details", () => {
    const result = evaluateBackupFreshness({
      snapshotId: SNAPSHOT_ID,
      manifest: {},
      backup: buildPgBackup(rows, new Date("2027-01-01T09:00:00.000Z")),
      manifestBytes: Buffer.from("{}"),
      backupBytes: Buffer.from("{}"),
      nowMs: NOW,
      maxAgeHours: 14,
    });
    const payload = buildFreshnessAlertPayload({ snapshotId: SNAPSHOT_ID, result });
    expect(payload.event).toBe("backup_freshness");
    expect(payload.count).toBeGreaterThan(0);
    expect(payload.text).toContain("backup freshness alert");
    const test = buildFreshnessAlertPayload(
      { snapshotId: null, result },
      { test: true },
    );
    expect(test.event).toBe("backup_freshness_test");
    expect(test.test).toBe(true);
  });
});
