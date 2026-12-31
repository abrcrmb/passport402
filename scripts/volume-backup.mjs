#!/usr/bin/env node
/**
 * Scheduled offsite backup of the testnet Railway volume files.
 *
 * Downloads the web SQLite database and the ntfy auth/cache databases with
 * the Railway CLI, validates each file, builds a manifest with SHA-256 hashes
 * and table counts, and commits one snapshot to a private GitHub repository.
 * It keeps the newest BACKUP_KEEP snapshots (default 14) and never prints
 * secrets or database rows.
 *
 * Required env: RAILWAY_API_TOKEN, RAILWAY_PROJECT_ID, RAILWAY_ENVIRONMENT_ID,
 * BACKUP_REPO, BACKUP_REPO_TOKEN. Optional: BACKUP_BRANCH (main), BACKUP_KEEP
 * (14), BACKUP_WEB_VOLUME (web-volume), BACKUP_NTFY_VOLUME (ntfy-volume),
 * BACKUP_SNAPSHOT_ID (for tests).
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BACKUP_FILES,
  MANIFEST_PATH,
  buildManifest,
  commitSnapshotToGitHub,
  expectedBackupPaths,
  inspectSqliteFile,
  requireEnv,
  sha256Buffer,
  snapshotIdForDate,
  validateManifest,
  volumeForFile,
} from "./lib/backup-store.mjs";

function argValue(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function cleanCliError(text) {
  return String(text ?? "")
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return (
        trimmed &&
        !trimmed.startsWith("warning:") &&
        !trimmed.includes("Config as Code") &&
        !trimmed.includes("Migrate:") &&
        !trimmed.includes("Existing files")
      );
    })
    .slice(-3)
    .join(" ")
    .slice(0, 300);
}

export function railwayVolumeDownload({ volume, remotePath, localPath, env = process.env }) {
  const result = spawnSync(
    "npx",
    [
      "-y",
      "@railway/cli@5.91.2",
      "volume",
      "files",
      "--volume",
      volume,
      "download",
      remotePath,
      localPath,
      "--overwrite",
      "--json",
    ],
    { encoding: "utf8", env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 },
  );
  if (result.error) {
    throw new Error(`Railway CLI failed for ${remotePath}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `Railway volume download failed for ${remotePath} (exit ${result.status}): ${cleanCliError(result.stderr)}`,
    );
  }
  if (!statSync(localPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Railway download did not create ${remotePath}.`);
  }
}

export async function runVolumeBackup(options = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const snapshotId =
    options.snapshotId ?? argValue(process.argv.slice(2), "--snapshot-id") ?? snapshotIdForDate(now);
  const keep = Number(options.keep ?? env.BACKUP_KEEP ?? 14);
  const branch = options.branch ?? env.BACKUP_BRANCH ?? "main";
  requireEnv(env, ["RAILWAY_API_TOKEN", "RAILWAY_PROJECT_ID", "RAILWAY_ENVIRONMENT_ID", "BACKUP_REPO", "BACKUP_REPO_TOKEN"]);
  if (!Number.isInteger(keep) || keep < 1) throw new Error("BACKUP_KEEP must be a positive integer.");

  const workdir = mkdtempSync(join(tmpdir(), "passport402-backup-"));
  try {
    const manifestFiles = [];
    const blobs = [];
    const volumes = {};
    for (const spec of BACKUP_FILES) {
      const volume = volumeForFile(spec, env);
      volumes[spec.path] = volume;
      const localPath = join(workdir, spec.path);
      mkdirSync(dirname(localPath), { recursive: true });
      railwayVolumeDownload({
        volume,
        remotePath: spec.remotePath,
        localPath,
        env: options.railwayEnv ?? env,
      });
      const data = readFileSync(localPath);
      if (data.length === 0) throw new Error(`${spec.path}: downloaded file is empty.`);
      const inspection = inspectSqliteFile(localPath, spec);
      if (inspection.errors.length > 0) {
        throw new Error(`Backup check failed for ${spec.path}: ${inspection.errors.join(" ")}`);
      }
      manifestFiles.push({
        path: spec.path,
        volume,
        remotePath: spec.remotePath,
        bytes: data.length,
        sha256: sha256Buffer(data),
        sqlite: { integrityCheck: inspection.integrityCheck, tables: inspection.tables },
      });
      blobs.push({ path: spec.path, data });
    }
    const manifest = buildManifest({
      snapshotId,
      createdAt: now,
      files: manifestFiles,
      volumes,
    });
    const manifestErrors = validateManifest(manifest, snapshotId);
    if (manifestErrors.length > 0) throw new Error(`Built manifest is invalid: ${manifestErrors.join(" ")}`);
    const manifestData = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const allFiles = [{ path: MANIFEST_PATH, data: manifestData }, ...blobs];
    const result = await commitSnapshotToGitHub({
      repo: env.BACKUP_REPO,
      token: env.BACKUP_REPO_TOKEN,
      branch,
      snapshotId,
      files: allFiles,
      keep,
    });
    return { snapshotId, manifest, commitSha: result.commitSha, pruned: result.pruned, files: expectedBackupPaths() };
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: node scripts/volume-backup.mjs [--snapshot-id YYYYMMDDTHHMMSSZ]");
    console.log("See README.md (Scheduled offsite backup) for the required GitHub secrets and Railway key.");
    return;
  }
  try {
    const result = await runVolumeBackup();
    const summary = result.manifest.files
      .map((file) => {
        const counts = Object.entries(file.sqlite.tables)
          .map(([table, count]) => `${table}=${count}`)
          .join(",");
        return `${file.path}: ${file.bytes} bytes sha256=${file.sha256.slice(0, 12)} (${counts})`;
      })
      .join("; ");
    console.log(
      `[backup] OK: snapshot ${result.snapshotId} commit ${result.commitSha.slice(0, 12)}` +
        (result.pruned.length ? `, pruned ${result.pruned.join(",")}` : "") +
        `. ${summary}`,
    );
  } catch (error) {
    console.error(`[backup] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
