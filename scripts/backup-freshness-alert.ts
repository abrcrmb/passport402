#!/usr/bin/env tsx
/**
 * Offsite Postgres backup freshness and read-back alert.
 *
 * Downloads the newest snapshot from the private backup repository, checks its
 * manifest and backup bytes, hashes, counts and canonical digests, and alerts
 * when the newest good snapshot is missing, invalid or too old. Never prints
 * the repository token, webhook URL or rows.
 *
 * Usage:
 *   BACKUP_REPO=... BACKUP_REPO_TOKEN=... ALERT_WEBHOOK_URL=... \
 *     npx tsx scripts/backup-freshness-alert.ts [--max-age-hours N] [--dry-run] [--test]
 */
import {
  validatePgBackup,
  validatePgOffsiteManifest,
  type PgBackupFile,
} from "./lib/app-data.ts";
import { decryptBackupBytes } from "./lib/backup-crypto.ts";
// @ts-expect-error plain .mjs helpers have no type declarations
import * as backupStore from "./lib/backup-store.mjs";
// @ts-expect-error plain .mjs helpers have no type declarations
import * as opsAlert from "./lib/ops-alert.mjs";

type TreeEntry = { path?: string; type?: string; sha?: string };
const { fetchGitHubBlob, getBranchTree, listSnapshotIdsFromTree, requireEnv, sha256Buffer } =
  backupStore as {
    fetchGitHubBlob: (input: { repo: string; token: string; sha: string }) => Promise<Buffer>;
    getBranchTree: (input: {
      repo: string;
      token: string;
      branch: string;
    }) => Promise<{ commitSha: string; treeSha: string; entries: TreeEntry[] } | null>;
    listSnapshotIdsFromTree: (entries: TreeEntry[], prefix?: string) => string[];
    requireEnv: (env: NodeJS.ProcessEnv, names: string[]) => void;
    sha256Buffer: (data: Buffer) => string;
  };
type OpsAlert = {
  sendOpsAlert: (input: {
    webhookUrl: string;
    webhookAuth?: string;
    payload: unknown;
  }) => Promise<{ status: number }>;
};
const { sendOpsAlert } = opsAlert as OpsAlert;

const DEFAULT_MAX_AGE_HOURS = 14;

function positiveNumber(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function parseArgs(argv: string[]): {
  help: boolean;
  dryRun: boolean;
  test: boolean;
  maxAgeHours?: string;
} {
  const result: { help: boolean; dryRun: boolean; test: boolean; maxAgeHours?: string } = {
    help: false,
    dryRun: false,
    test: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--dry-run") result.dryRun = true;
    else if (arg === "--test") result.test = true;
    else if (arg === "--max-age-hours") result.maxAgeHours = argv[++i];
    else if (arg.startsWith("--max-age-hours=")) {
      result.maxAgeHours = arg.slice("--max-age-hours=".length);
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

export interface FreshnessInput {
  snapshotId: string;
  manifest: unknown;
  backup: PgBackupFile;
  manifestBytes: Buffer;
  backupBytes: Buffer;
  nowMs?: number;
  maxAgeHours?: number;
}

export interface FreshnessResult {
  ok: boolean;
  errors: string[];
  stale: boolean;
  ageHours: number;
  maxAgeHours: number;
  counts: Record<string, number> | null;
}

/** Pure freshness and read-back validation for one downloaded snapshot. */
export function evaluateBackupFreshness({
  snapshotId,
  manifest,
  backup,
  manifestBytes,
  backupBytes,
  nowMs = Date.now(),
  maxAgeHours = DEFAULT_MAX_AGE_HOURS,
}: FreshnessInput): FreshnessResult {
  const errors: string[] = [];
  const limit = Number(maxAgeHours);
  if (!Number.isFinite(limit) || limit <= 0) {
    errors.push("BACKUP_MAX_AGE_HOURS must be a positive number.");
  }
  if (!/^\d{8}T\d{6}Z$/.test(snapshotId)) errors.push("Snapshot ID is invalid.");

  const validationErrors = [
    ...validatePgOffsiteManifest(manifest, backup),
    ...validatePgBackup(backup),
  ];
  errors.push(...validationErrors);

  const info =
    manifest && typeof manifest === "object"
      ? (manifest as { snapshotId?: unknown; createdAt?: unknown; backup?: { bytes?: unknown; sha256?: unknown } })
      : {};
  if (info.snapshotId !== snapshotId) errors.push("Manifest snapshotId does not match the latest snapshot.");
  if (info.backup && typeof info.backup === "object") {
    if (info.backup.bytes !== backupBytes.length) {
      errors.push(`Backup size ${backupBytes.length} does not match manifest ${String(info.backup.bytes)}.`);
    }
    const digest = sha256Buffer(backupBytes);
    if (info.backup.sha256 !== digest) {
      errors.push(`Backup SHA-256 ${digest.slice(0, 12)} does not match manifest ${String(info.backup.sha256).slice(0, 12)}.`);
    }
  }
  if (info.createdAt && backup.createdAt && info.createdAt !== backup.createdAt) {
    errors.push("Manifest createdAt does not match the backup.");
  }
  if (manifestBytes.length === 0) errors.push("Manifest file is empty.");

  const createdMs = Date.parse(String(info.createdAt ?? ""));
  const ageHours = Number.isFinite(createdMs) ? (nowMs - createdMs) / 3_600_000 : NaN;
  const stale = Number.isFinite(ageHours) && Number.isFinite(limit) && ageHours > limit;
  if (!Number.isFinite(createdMs)) {
    errors.push("Snapshot createdAt is not a valid timestamp.");
  } else {
    if (stale) errors.push(`Latest backup is stale: ${ageHours.toFixed(1)} h old (limit ${limit} h).`);
    if (ageHours < -1) errors.push(`Latest backup timestamp is in the future (${(-ageHours).toFixed(1)} h ahead).`);
  }

  const tables = backup && typeof backup === "object" ? backup.tables : null;
  const counts = tables
    ? Object.fromEntries(Object.entries(tables).map(([table, entry]) => [table, Number(entry?.rowCount ?? 0)]))
    : null;
  return { ok: errors.length === 0, errors, stale, ageHours, maxAgeHours: limit, counts };
}

export function buildFreshnessAlertPayload(
  {
    snapshotId,
    result,
  }: {
    snapshotId?: string | null;
    result: FreshnessResult;
  },
  { test = false, nowMs = Date.now() }: { test?: boolean; nowMs?: number } = {},
) {
  if (test) {
    return {
      event: "backup_freshness_test",
      test: true,
      generatedAt: new Date(nowMs).toISOString(),
      count: 0,
      issues: [],
      text: "Passport 402: test backup-freshness alert. No backup issue.",
    };
  }
  const issues = [...result.errors];
  const lines = issues.map((issue) => `- ${issue}`).join("\n");
  return {
    event: "backup_freshness",
    generatedAt: new Date(nowMs).toISOString(),
    count: issues.length,
    snapshotId: snapshotId ?? null,
    ageHours: Number.isFinite(result.ageHours) ? Number(result.ageHours.toFixed(1)) : null,
    maxAgeHours: result.maxAgeHours,
    stale: result.stale,
    counts: result.counts,
    issues,
    issueCount: result.errors.length,
    text: `Passport 402: backup freshness alert${snapshotId ? ` (${snapshotId})` : ""}\n${lines}`,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: BACKUP_REPO=... BACKUP_REPO_TOKEN=... npx tsx scripts/backup-freshness-alert.ts [--max-age-hours N] [--dry-run] [--test]",
    );
    return;
  }
  const env = process.env;
  const webhookUrl = (env.ALERT_WEBHOOK_URL ?? "").trim();
  const webhookAuth = (env.ALERT_WEBHOOK_AUTH ?? "").trim();
  if (args.test) {
    const payload = buildFreshnessAlertPayload(
      { snapshotId: null, result: { ok: true, errors: [], stale: false, ageHours: 0, maxAgeHours: DEFAULT_MAX_AGE_HOURS, counts: null } },
      { test: true },
    );
    if (args.dryRun) {
      console.log("[backup-freshness] DRY RUN test alert; no alert sent.");
      return;
    }
    const sent = await sendOpsAlert({ webhookUrl, webhookAuth, payload });
    console.log(`[backup-freshness] TEST ALERT SENT: HTTP ${sent.status}.`);
    return;
  }

  const maxAgeHours = positiveNumber(
    args.maxAgeHours ?? env.BACKUP_MAX_AGE_HOURS,
    DEFAULT_MAX_AGE_HOURS,
  );
  const nowMs = Number(env.BACKUP_FRESHNESS_NOW_MS || Date.now());
  let snapshotId: string | null = null;
  let result: FreshnessResult;
  try {
    requireEnv(env, ["BACKUP_REPO", "BACKUP_REPO_TOKEN"]);
    const repo = String(env.BACKUP_REPO);
    const token = String(env.BACKUP_REPO_TOKEN);
    const branch = env.BACKUP_BRANCH || "main";
    const head = await getBranchTree({ repo, token, branch });
    const ids = head ? listSnapshotIdsFromTree(head.entries, "pg-snapshots") : [];
    if (ids.length === 0) throw new Error("No Postgres backup snapshots were found in the backup repository.");
    snapshotId = ids[ids.length - 1] ?? null;
    if (!snapshotId) throw new Error("No Postgres backup snapshot ID was found.");
    const prefix = `pg-snapshots/${snapshotId}/`;
    const shaFor = (name: string) =>
      head?.entries.find((entry) => entry.type === "blob" && entry.path === `${prefix}${name}`)?.sha;
    const manifestSha = shaFor("manifest.json");
    const backupSha = shaFor("backup.json");
    if (!manifestSha || !backupSha) throw new Error(`Snapshot ${snapshotId} is missing manifest.json or backup.json.`);
    const [manifestBytes, backupBytes] = await Promise.all([
      fetchGitHubBlob({ repo, token, sha: manifestSha }),
      fetchGitHubBlob({ repo, token, sha: backupSha }),
    ]);
    let manifest: unknown;
    try {
      manifest = JSON.parse(manifestBytes.toString("utf8"));
    } catch {
      throw new Error(`Snapshot ${snapshotId} manifest is not valid JSON.`);
    }
    let plainBackupBytes = backupBytes;
    if (manifest && typeof manifest === "object" && (manifest as { encrypted?: unknown }).encrypted === true) {
      const encryptionKey = (env.BACKUP_ENCRYPTION_KEY ?? "").trim();
      if (!encryptionKey) {
        throw new Error(`Snapshot ${snapshotId} is encrypted; BACKUP_ENCRYPTION_KEY is required.`);
      }
      plainBackupBytes = decryptBackupBytes(backupBytes, encryptionKey);
    }
    let backup: PgBackupFile;
    try {
      backup = JSON.parse(plainBackupBytes.toString("utf8")) as PgBackupFile;
    } catch {
      throw new Error(`Snapshot ${snapshotId} backup is not valid JSON.`);
    }
    result = evaluateBackupFreshness({
      snapshotId,
      manifest,
      backup,
      manifestBytes,
      backupBytes,
      nowMs,
      maxAgeHours,
    });
  } catch (error) {
    result = {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
      stale: false,
      ageHours: NaN,
      maxAgeHours,
      counts: null,
    };
  }

  if (result.ok) {
    console.log(
      `[backup-freshness] OK snapshot=${snapshotId} ageHours=${result.ageHours.toFixed(1)} maxAgeHours=${result.maxAgeHours} tables=${JSON.stringify(result.counts)}`,
    );
    return;
  }
  for (const issue of result.errors) console.error(`[backup-freshness] ISSUE: ${issue}`);
  if (args.dryRun) {
    console.error("[backup-freshness] DRY RUN: no alert sent.");
    process.exitCode = 1;
    return;
  }
  try {
    const payload = buildFreshnessAlertPayload({ snapshotId, result });
    const sent = await sendOpsAlert({ webhookUrl, webhookAuth, payload });
    console.log(`[backup-freshness] ALERT SENT: ${payload.count} issue(s), HTTP ${sent.status}.`);
  } catch (error) {
    console.error(`[backup-freshness] ALERT FAILED: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
