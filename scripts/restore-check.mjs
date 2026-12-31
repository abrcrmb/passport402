#!/usr/bin/env node
/**
 * Restore verification for the scheduled offsite backups.
 *
 * Reads the newest snapshot (or RESTORE_SNAPSHOT) from the private GitHub
 * backup repository, downloads every file, checks its SHA-256 hash and byte
 * size, runs SQLite PRAGMA integrity_check and schema/count checks, and
 * compares table counts with the manifest. It does not touch the Railway
 * volumes; use the manual restore steps in README.md for a real overwrite.
 *
 * Required env: BACKUP_REPO, BACKUP_REPO_TOKEN. Optional: BACKUP_BRANCH
 * (main), RESTORE_SNAPSHOT, BACKUP_MAX_AGE_HOURS (36), RESTORE_NOW_MS (tests).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  BACKUP_FILES,
  fetchGitHubBlob,
  getSnapshotFromGitHub,
  inspectSqliteFile,
  requireEnv,
  sha256Buffer,
  snapshotAgeErrors,
} from "./lib/backup-store.mjs";

function sameCounts(actual, expected) {
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected ?? {}).sort();
  if (actualKeys.length !== expectedKeys.length) return false;
  return actualKeys.every((key, index) => key === expectedKeys[index] && actual[key] === expected[key]);
}

export async function runRestoreCheck(options = {}) {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Number(env.RESTORE_NOW_MS || Date.now());
  const maxAgeHours = Number(options.maxAgeHours ?? env.BACKUP_MAX_AGE_HOURS ?? 36);
  const branch = options.branch ?? env.BACKUP_BRANCH ?? "main";
  requireEnv(env, ["BACKUP_REPO", "BACKUP_REPO_TOKEN"]);
  const snapshot = await getSnapshotFromGitHub({
    repo: env.BACKUP_REPO,
    token: env.BACKUP_REPO_TOKEN,
    branch,
    snapshotId: options.snapshotId ?? env.RESTORE_SNAPSHOT,
  });
  const errors = snapshotAgeErrors(snapshot.manifest.createdAt, nowMs, maxAgeHours);
  const workdir = mkdtempSync(join(tmpdir(), "passport402-restore-"));
  const checked = [];
  try {
    for (const file of snapshot.manifest.files) {
      const spec = BACKUP_FILES.find((item) => item.path === file.path);
      if (!spec) {
        errors.push(`Unexpected manifest file: ${file.path}.`);
        continue;
      }
      const data = await fetchGitHubBlob({
        repo: env.BACKUP_REPO,
        token: env.BACKUP_REPO_TOKEN,
        sha: snapshot.blobSha(file.path),
      });
      if (data.length !== file.bytes) {
        errors.push(`${file.path}: size ${data.length} does not match manifest ${file.bytes}.`);
      }
      const hash = sha256Buffer(data);
      if (hash !== file.sha256) {
        errors.push(`${file.path}: SHA-256 ${hash.slice(0, 12)} does not match manifest ${file.sha256.slice(0, 12)}.`);
      }
      const target = resolve(workdir, file.path);
      if (!target.startsWith(`${resolve(workdir)}/`)) {
        errors.push(`${file.path}: path escapes the restore directory.`);
        continue;
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
      const inspection = inspectSqliteFile(target, spec);
      errors.push(...inspection.errors);
      if (inspection.integrityCheck !== file.sqlite.integrityCheck) {
        errors.push(
          `${file.path}: integrity_check ${String(inspection.integrityCheck)} does not match manifest ${String(file.sqlite.integrityCheck)}.`,
        );
      }
      if (!sameCounts(inspection.tables, file.sqlite.tables)) {
        errors.push(`${file.path}: table counts do not match the manifest.`);
      }
      checked.push({ path: file.path, bytes: data.length, tables: inspection.tables });
    }
    if (errors.length > 0) {
      throw new Error(errors.join(" "));
    }
    return { snapshotId: snapshot.snapshotId, manifest: snapshot.manifest, commitSha: snapshot.commitSha, checked };
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: node scripts/restore-check.mjs [--snapshot YYYYMMDDTHHMMSSZ]");
    console.log("Downloads the latest offsite backup and verifies hashes, SQLite integrity and schema.");
    return;
  }
  try {
    const args = process.argv.slice(2);
    const index = args.indexOf("--snapshot");
    const snapshotId = index >= 0 ? args[index + 1] : undefined;
    const result = await runRestoreCheck({ snapshotId });
    const summary = result.checked
      .map((file) => {
        const counts = Object.entries(file.tables)
          .map(([table, count]) => `${table}=${count}`)
          .join(",");
        return `${file.path}: ${file.bytes} bytes (${counts})`;
      })
      .join("; ");
    console.log(
      `[restore-check] OK: snapshot ${result.snapshotId} (${result.manifest.createdAt}) verified hashes, SQLite integrity and counts; commit ${result.commitSha.slice(0, 12)}. ${summary}`,
    );
  } catch (error) {
    console.error(`[restore-check] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
