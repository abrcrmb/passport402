#!/usr/bin/env tsx
/**
 * Scheduled offsite backup of the managed Postgres app tables.
 *
 * Testnet only. Runs the existing `npm run pg:backup` script, validates the
 * JSON backup, commits it with a manifest to the private GitHub backup
 * repository under `pg-snapshots/`, keeps the newest BACKUP_KEEP snapshots,
 * and can run `npm run pg:restore-check` against the same database.
 *
 * The backup contains app rows (including served payloads). It stays in a
 * mode-600 temporary file and the private backup repository. Never print the
 * database URL or rows.
 *
 * Required env: DATABASE_URL, BACKUP_REPO, BACKUP_REPO_TOKEN.
 * Optional env: BACKUP_BRANCH (main), BACKUP_KEEP (28), BACKUP_SNAPSHOT_ID,
 * PG_RESTORE_CHECK (1 to run the restore check), BACKUP_ENCRYPTION_KEY
 * (base64url 32-byte key for AES-256-GCM backup encryption),
 * BACKUP_SECONDARY_REPO + BACKUP_SECONDARY_REPO_TOKEN (second private repo copy).
 *
 * Usage:
 *   npm run pg:offsite-backup -- [--restore-check] [--snapshot-id YYYYMMDDTHHMMSSZ]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APP_TABLES,
  buildPgOffsiteManifest,
  validatePgBackup,
  validatePgOffsiteManifest,
  type PgBackupFile,
} from "./lib/app-data.ts";
import { decryptBackupBytes, encryptBackupBytes } from "./lib/backup-crypto.ts";
// @ts-expect-error plain .mjs helpers have no type declarations
import * as backupStore from "./lib/backup-store.mjs";

type CommitResult = { commitSha: string; pruned: string[] };
type TreeEntry = { path?: string; type?: string; sha?: string };
const {
  commitSnapshotToGitHub,
  fetchGitHubBlob,
  getBranchTree,
  isSnapshotId,
  requireEnv,
  sha256Buffer,
  snapshotIdForDate,
} = backupStore as {
  commitSnapshotToGitHub: (input: {
    repo: string;
    token: string;
    branch: string;
    snapshotId: string;
    files: { path: string; data: Buffer }[];
    keep: number;
    prefix: string;
    message: string;
  }) => Promise<CommitResult>;
  fetchGitHubBlob: (input: { repo: string; token: string; sha: string }) => Promise<Buffer>;
  getBranchTree: (input: {
    repo: string;
    token: string;
    branch: string;
  }) => Promise<{ commitSha: string; treeSha: string; entries: TreeEntry[] } | null>;
  isSnapshotId: (value: unknown) => boolean;
  requireEnv: (env: NodeJS.ProcessEnv, names: string[]) => void;
  sha256Buffer: (data: Buffer) => string;
  snapshotIdForDate: (date: Date) => string;
};

function parseArgs(argv: string[]): { help: boolean; restoreCheck: boolean; snapshotId?: string } {
  const result: { help: boolean; restoreCheck: boolean; snapshotId?: string } = {
    help: false,
    restoreCheck: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--restore-check") result.restoreCheck = true;
    else if (arg === "--snapshot-id") result.snapshotId = argv[++i];
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

function cleanCommandError(result: { stderr?: string | Buffer | null; stdout?: string | Buffer | null; status?: number | null }) {
  const text = `${result.stderr ?? ""}\n${result.stdout ?? ""}`
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3)
    .join(" ")
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://<redacted>");
  return text.slice(0, 300);
}

function runNpmScript(script: string, extraArgs: string[], env: NodeJS.ProcessEnv, timeoutMs: number) {
  const result = spawnSync("npm", ["run", "--silent", script, "--", ...extraArgs], {
    encoding: "utf8",
    env,
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw new Error(`${script} failed to start: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${script} failed (exit ${result.status}): ${cleanCommandError(result)}`);
  }
  return result;
}

async function verifyCommittedSnapshot({
  repo,
  token,
  branch,
  snapshotId,
  manifestData,
  backupData,
  backup,
  encryptionKey,
}: {
  repo: string;
  token: string;
  branch: string;
  snapshotId: string;
  manifestData: Buffer;
  backupData: Buffer;
  backup: PgBackupFile;
  encryptionKey: string;
}): Promise<void> {
  const head = await getBranchTree({ repo, token, branch });
  if (!head) throw new Error("Read-back failed: backup branch has no commits.");
  const prefix = `pg-snapshots/${snapshotId}/`;
  const shaFor = (name: string) =>
    head.entries.find((entry) => entry.type === "blob" && entry.path === `${prefix}${name}`)?.sha;
  const manifestSha = shaFor("manifest.json");
  const backupSha = shaFor("backup.json");
  if (!manifestSha || !backupSha) throw new Error("Read-back failed: committed snapshot files are missing.");
  const [readManifestData, readBackupData] = await Promise.all([
    fetchGitHubBlob({ repo, token, sha: manifestSha }),
    fetchGitHubBlob({ repo, token, sha: backupSha }),
  ]);
  if (!readManifestData.equals(manifestData)) throw new Error("Read-back failed: manifest bytes do not match.");
  if (!readBackupData.equals(backupData)) throw new Error("Read-back failed: backup bytes do not match.");
  let readManifest: unknown;
  try {
    readManifest = JSON.parse(readManifestData.toString("utf8"));
  } catch {
    throw new Error("Read-back failed: committed manifest is not valid JSON.");
  }
  let plainBackupData = readBackupData;
  if (readManifest && typeof readManifest === "object" && (readManifest as { encrypted?: unknown }).encrypted === true) {
    if (!encryptionKey) {
      throw new Error("Read-back failed: snapshot is encrypted but BACKUP_ENCRYPTION_KEY is not set.");
    }
    plainBackupData = decryptBackupBytes(readBackupData, encryptionKey);
  }
  let readBackup: PgBackupFile;
  try {
    readBackup = JSON.parse(plainBackupData.toString("utf8")) as PgBackupFile;
  } catch {
    throw new Error("Read-back failed: committed backup is not valid JSON.");
  }
  const errors = [
    ...validatePgOffsiteManifest(readManifest, readBackup),
    ...validatePgBackup(readBackup),
  ];
  if (errors.length > 0) throw new Error(`Read-back failed: ${errors.join(" ")}`);
  if (readBackup.createdAt !== backup.createdAt) throw new Error("Read-back failed: backup createdAt changed.");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: DATABASE_URL=... npm run pg:offsite-backup -- [--restore-check] [--snapshot-id YYYYMMDDTHHMMSSZ]");
    console.log("Requires BACKUP_REPO and BACKUP_REPO_TOKEN. Commits to pg-snapshots/ in a private repository.");
    return;
  }
  const env = process.env;
  requireEnv(env, ["DATABASE_URL", "BACKUP_REPO", "BACKUP_REPO_TOKEN"]);
  const keep = Number(env.BACKUP_KEEP ?? 28);
  if (!Number.isInteger(keep) || keep < 1) throw new Error("BACKUP_KEEP must be a positive integer.");
  const branch = env.BACKUP_BRANCH || "main";
  const encryptionKey = (env.BACKUP_ENCRYPTION_KEY ?? "").trim();
  const secondaryRepo = (env.BACKUP_SECONDARY_REPO ?? "").trim();
  const secondaryToken = (env.BACKUP_SECONDARY_REPO_TOKEN ?? "").trim();
  if (Boolean(secondaryRepo) !== Boolean(secondaryToken)) {
    throw new Error("Set both BACKUP_SECONDARY_REPO and BACKUP_SECONDARY_REPO_TOKEN, or neither.");
  }

  const workdir = mkdtempSync(join(tmpdir(), "passport402-pg-offsite-"));
  const backupPath = join(workdir, "backup.json");
  try {
    runNpmScript("pg:backup", ["--out", backupPath], env, 240_000);

    let backup: PgBackupFile;
    let backupData: Buffer;
    try {
      backupData = readFileSync(backupPath);
      backup = JSON.parse(backupData.toString("utf8")) as PgBackupFile;
    } catch {
      throw new Error("Backup file is not valid JSON.");
    }
    const backupErrors = validatePgBackup(backup);
    if (backupErrors.length > 0) throw new Error(`Backup is invalid: ${backupErrors.join(" ")}`);

    const snapshotId =
      args.snapshotId ?? env.BACKUP_SNAPSHOT_ID ?? snapshotIdForDate(new Date(backup.createdAt));
    if (!isSnapshotId(snapshotId)) throw new Error("Snapshot ID must use YYYYMMDDTHHMMSSZ.");

    const encrypted = encryptionKey.length > 0;
    const storedBackupData = encrypted ? encryptBackupBytes(backupData, encryptionKey) : backupData;
    const manifest = buildPgOffsiteManifest({
      snapshotId,
      backup,
      bytes: storedBackupData.length,
      sha256: sha256Buffer(storedBackupData),
      encrypted,
    });
    const manifestErrors = validatePgOffsiteManifest(manifest, backup);
    if (manifestErrors.length > 0) throw new Error(`Built manifest is invalid: ${manifestErrors.join(" ")}`);
    const manifestData = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const files = [
      { path: "backup.json", data: storedBackupData },
      { path: "manifest.json", data: manifestData },
    ];

    const result = await commitSnapshotToGitHub({
      repo: String(env.BACKUP_REPO),
      token: String(env.BACKUP_REPO_TOKEN),
      branch,
      snapshotId,
      files,
      keep,
      prefix: "pg-snapshots",
      message: `backup: pg snapshot ${snapshotId} (testnet app tables)`,
    });

    await verifyCommittedSnapshot({
      repo: String(env.BACKUP_REPO),
      token: String(env.BACKUP_REPO_TOKEN),
      branch,
      snapshotId,
      manifestData,
      backupData: storedBackupData,
      backup,
      encryptionKey,
    });

    let secondaryCommit: CommitResult | null = null;
    if (secondaryRepo) {
      secondaryCommit = await commitSnapshotToGitHub({
        repo: secondaryRepo,
        token: secondaryToken,
        branch,
        snapshotId,
        files,
        keep,
        prefix: "pg-snapshots",
        message: `backup: pg snapshot ${snapshotId} (testnet app tables, secondary copy)`,
      });
      await verifyCommittedSnapshot({
        repo: secondaryRepo,
        token: secondaryToken,
        branch,
        snapshotId,
        manifestData,
        backupData: storedBackupData,
        backup,
        encryptionKey,
      });
    }

    let restoreChecked = false;
    if (args.restoreCheck || env.PG_RESTORE_CHECK === "1") {
      runNpmScript("pg:restore-check", ["--backup", backupPath], env, 240_000);
      restoreChecked = true;
    }

    const counts = Object.fromEntries(APP_TABLES.map((table) => [table, backup.tables[table].rowCount]));
    console.log(
      `[pg-offsite-backup] OK snapshot=${snapshotId} commit=${result.commitSha.slice(0, 12)}` +
        ` bytes=${storedBackupData.length} sha256=${manifest.backup.sha256.slice(0, 12)}` +
        ` readBack=ok restoreCheck=${restoreChecked ? "ok" : "skipped"}` +
        ` encrypted=${encrypted ? "ok" : "off"} secondary=${secondaryCommit ? "ok" : "off"}` +
        (result.pruned.length ? ` pruned=${result.pruned.join(",")}` : "") +
        ` tables=${JSON.stringify(counts)}`,
    );
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`[pg-offsite-backup] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
