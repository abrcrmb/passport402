/**
 * Shared helpers for testnet volume backups and restore verification.
 * No dependencies: uses Node built-ins and the GitHub REST API.
 *
 * Backups go to a private GitHub repository, offsite from Railway. The
 * manifest holds file hashes and SQLite table counts only, never row data.
 */

import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_PATH = "manifest.json";

/** The three testnet volume files to back up. Paths are inside the snapshot. */
export const BACKUP_FILES = [
  {
    path: "web/passport.db",
    volumeEnv: "BACKUP_WEB_VOLUME",
    defaultVolume: "web-volume",
    remotePath: "/passport.db",
    requiredTables: ["invoices", "kv", "demo_runs"],
    minRows: {},
    requiredColumns: {
      invoices: [
        "id",
        "resource",
        "seller",
        "price6",
        "price7",
        "status",
        "created_at",
        "proof_at",
        "paid_at",
        "served_at",
        "base_tx",
        "lz_guid",
        "stellar_tx",
        "served_payload",
      ],
    },
  },
  {
    path: "ntfy/auth.db",
    volumeEnv: "BACKUP_NTFY_VOLUME",
    defaultVolume: "ntfy-volume",
    remotePath: "/auth.db",
    requiredTables: ["user", "user_access", "user_token"],
    minRows: { user: 1 },
    requiredColumns: {},
  },
  {
    path: "ntfy/cache.db",
    volumeEnv: "BACKUP_NTFY_VOLUME",
    defaultVolume: "ntfy-volume",
    remotePath: "/cache.db",
    requiredTables: ["messages"],
    minRows: {},
    requiredColumns: {},
  },
];

export function expectedBackupPaths() {
  return BACKUP_FILES.map((file) => file.path);
}

export function requireEnv(env, names) {
  const missing = names.filter((name) => !env[name] || !String(env[name]).trim());
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}.`);
  }
}

export function volumeForFile(spec, env = process.env) {
  const volume = String(env[spec.volumeEnv] || spec.defaultVolume || "").trim();
  if (!/^[A-Za-z0-9._-]+$/.test(volume)) {
    throw new Error(`${spec.volumeEnv} is not a valid volume name.`);
  }
  return volume;
}

export function sha256Buffer(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** UTC snapshot ID in the form YYYYMMDDTHHMMSSZ. */
export function snapshotIdForDate(date) {
  const iso = new Date(date).toISOString();
  return iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function isSnapshotId(id) {
  return typeof id === "string" && /^\d{8}T\d{6}Z$/.test(id);
}

export function listSnapshotIdsFromTree(entries, prefix = "snapshots") {
  const safePrefix = String(prefix ?? "snapshots");
  const ids = new Set();
  for (const entry of entries ?? []) {
    const path = String(entry.path ?? "");
    if (!path.startsWith(`${safePrefix}/`)) continue;
    const match = /^([^/]+)\//.exec(path.slice(safePrefix.length + 1));
    if (match && isSnapshotId(match[1])) ids.add(match[1]);
  }
  return [...ids].sort();
}

/** Return the old snapshot IDs to delete, keeping the newest `keep` including `newId`. */
export function selectSnapshotsToPrune(existingIds, newId, keep) {
  const limit = Number(keep);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("BACKUP_KEEP must be a positive integer.");
  }
  const ids = [...new Set([...existingIds, newId])].filter(isSnapshotId).sort();
  const keepSet = new Set(ids.slice(-limit));
  return ids.filter((id) => id !== newId && !keepSet.has(id));
}

/**
 * Open one SQLite file, run PRAGMA integrity_check and collect table counts.
 * Returns a list of errors; never prints row data.
 */
export function inspectSqliteFile(filePath, spec) {
  const errors = [];
  const tables = {};
  const columns = {};
  let integrityCheck = null;
  let db = null;
  try {
    db = new DatabaseSync(filePath);
    const integrityRows = db.prepare("PRAGMA integrity_check").all();
    integrityCheck = integrityRows.map((row) => String(Object.values(row)[0])).join("; ");
    if (integrityCheck !== "ok") {
      errors.push(`${spec.path}: SQLite integrity_check returned ${integrityCheck}.`);
    }
    const tableNames = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => String(row.name));
    for (const name of tableNames) {
      const quoted = `"${name.replaceAll('"', '""')}"`;
      tables[name] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quoted}`).get().n);
    }
    for (const required of spec.requiredTables ?? []) {
      if (!(required in tables)) errors.push(`${spec.path}: required table ${required} is missing.`);
    }
    for (const [table, minimum] of Object.entries(spec.minRows ?? {})) {
      if ((tables[table] ?? 0) < minimum) {
        errors.push(`${spec.path}: table ${table} has ${tables[table] ?? 0} rows, expected at least ${minimum}.`);
      }
    }
    for (const [table, requiredColumns] of Object.entries(spec.requiredColumns ?? {})) {
      if (!(table in tables)) continue;
      const quotedTable = `"${table.replaceAll('"', '""')}"`;
      const names = db
        .prepare(`PRAGMA table_info(${quotedTable})`)
        .all()
        .map((row) => String(row.name));
      columns[table] = names;
      for (const column of requiredColumns) {
        if (!names.includes(column)) {
          errors.push(`${spec.path}: table ${table} is missing column ${column}.`);
        }
      }
    }
  } catch (error) {
    errors.push(`${spec.path}: cannot open SQLite database (${error instanceof Error ? error.message : String(error)}).`);
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors on a bad file
    }
  }
  return { integrityCheck, tables, columns, errors };
}

export function buildManifest({ snapshotId, createdAt = new Date(), files, volumes = {} }) {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    snapshotId,
    createdAt: new Date(createdAt).toISOString(),
    testnetOnly: true,
    files,
    volumes,
  };
}

/** Validate the manifest shape and required fields. Returns error strings. */
export function validateManifest(manifest, expectedSnapshotId) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") return ["Manifest is not a JSON object."];
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push(`Manifest schemaVersion is ${String(manifest.schemaVersion)}, expected ${MANIFEST_SCHEMA_VERSION}.`);
  }
  if (manifest.testnetOnly !== true) errors.push("Manifest testnetOnly is not true.");
  if (!isSnapshotId(manifest.snapshotId)) errors.push("Manifest snapshotId is invalid.");
  if (expectedSnapshotId && manifest.snapshotId !== expectedSnapshotId) {
    errors.push(`Manifest snapshotId ${String(manifest.snapshotId)} does not match ${expectedSnapshotId}.`);
  }
  if (!Number.isFinite(Date.parse(manifest.createdAt))) {
    errors.push("Manifest createdAt is not a valid timestamp.");
  }
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  if (files.length !== BACKUP_FILES.length) {
    errors.push(`Manifest has ${files.length} files, expected ${BACKUP_FILES.length}.`);
  }
  const expected = expectedBackupPaths();
  const seen = new Set();
  for (const file of files) {
    if (!file || typeof file !== "object") {
      errors.push("Manifest file entry is not an object.");
      continue;
    }
    if (!expected.includes(file.path)) {
      errors.push(`Manifest has an unexpected file path: ${String(file.path)}.`);
      continue;
    }
    if (seen.has(file.path)) errors.push(`Manifest repeats file path: ${file.path}.`);
    seen.add(file.path);
    if (!/^[0-9a-f]{64}$/.test(String(file.sha256 ?? ""))) {
      errors.push(`${file.path}: sha256 is not a 64-character hex string.`);
    }
    if (!Number.isInteger(file.bytes) || file.bytes < 0) {
      errors.push(`${file.path}: bytes is not a non-negative integer.`);
    }
    if (!file.sqlite || typeof file.sqlite !== "object") {
      errors.push(`${file.path}: sqlite metadata is missing.`);
    } else {
      if (file.sqlite.integrityCheck !== "ok") {
        errors.push(`${file.path}: manifest integrityCheck is not ok.`);
      }
      if (!file.sqlite.tables || typeof file.sqlite.tables !== "object") {
        errors.push(`${file.path}: manifest sqlite.tables is missing.`);
      }
    }
  }
  for (const path of expected) {
    if (!seen.has(path)) errors.push(`Manifest is missing file: ${path}.`);
  }
  return errors;
}

/** Fail when the newest snapshot is older than maxAgeHours, or clearly in the future. */
export function snapshotAgeErrors(createdAt, nowMs = Date.now(), maxAgeHours = 36) {
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return ["Manifest createdAt is not a valid timestamp."];
  const limit = Number(maxAgeHours);
  if (!Number.isFinite(limit) || limit <= 0) return ["BACKUP_MAX_AGE_HOURS must be a positive number."];
  const errors = [];
  const ageHours = (nowMs - createdMs) / 3_600_000;
  if (ageHours > limit) {
    errors.push(`Latest backup is stale: ${ageHours.toFixed(1)} h old (limit ${limit} h).`);
  }
  if (ageHours < -1) {
    errors.push(`Latest backup timestamp is in the future (${(-ageHours).toFixed(1)} h ahead).`);
  }
  return errors;
}

const GITHUB_API = "https://api.github.com";

function validRepo(repo) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo ?? ""))) {
    throw new Error("BACKUP_REPO must be in owner/name form.");
  }
  return repo;
}

function validBranch(branch) {
  if (!/^[A-Za-z0-9._/-]+$/.test(String(branch ?? ""))) {
    throw new Error("BACKUP_BRANCH has invalid characters.");
  }
  return branch;
}

async function githubRequest({ repo, token, method = "GET", path, body }) {
  validRepo(repo);
  const response = await fetch(`${GITHUB_API}/repos/${repo}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = data && typeof data === "object" && "message" in data ? String(data.message) : response.statusText;
    throw new Error(`GitHub API ${method} /repos/${repo}${path} failed: HTTP ${response.status} ${message}`);
  }
  return data;
}

export async function assertPrivateBackupRepo({ repo, token }) {
  const info = await githubRequest({ repo, token, path: "" });
  if (!info || info.private !== true) {
    throw new Error(`Backup destination ${repo} must be a private repository.`);
  }
  return info;
}

export async function getBranchTree({ repo, token, branch }) {
  validBranch(branch);
  let ref;
  try {
    ref = await githubRequest({ repo, token, path: `/git/ref/heads/${branch}` });
  } catch (error) {
    if (/HTTP (404|409)/.test(String(error))) return null;
    throw error;
  }
  const commit = await githubRequest({ repo, token, path: `/git/commits/${ref.object.sha}` });
  const tree = await githubRequest({ repo, token, path: `/git/trees/${commit.tree.sha}?recursive=1` });
  if (tree.truncated) {
    throw new Error("Backup repository tree is truncated; cannot list snapshots safely.");
  }
  return { commitSha: ref.object.sha, treeSha: commit.tree.sha, entries: tree.tree ?? [] };
}

export async function commitSnapshotToGitHub({
  repo,
  token,
  branch,
  snapshotId,
  files,
  keep,
  prefix = "snapshots",
  message,
}) {
  if (!isSnapshotId(snapshotId)) throw new Error("Snapshot ID is invalid.");
  const safePrefix = String(prefix ?? "snapshots").replace(/^\/+|\/+$/g, "");
  if (!/^[A-Za-z0-9._-]+$/.test(safePrefix)) throw new Error("Snapshot prefix is invalid.");
  await assertPrivateBackupRepo({ repo, token });
  const head = await getBranchTree({ repo, token, branch });
  const existingIds = head ? listSnapshotIdsFromTree(head.entries, safePrefix) : [];
  const pruneIds = selectSnapshotsToPrune(existingIds, snapshotId, keep);
  const entries = [];
  for (const file of files) {
    const blob = await githubRequest({
      repo,
      token,
      method: "POST",
      path: "/git/blobs",
      body: { content: file.data.toString("base64"), encoding: "base64" },
    });
    entries.push({
      path: `${safePrefix}/${snapshotId}/${file.path}`,
      mode: "100644",
      type: "blob",
      sha: blob.sha,
    });
  }
  const prunePrefixes = pruneIds.map((id) => `${safePrefix}/${id}/`);
  for (const entry of head?.entries ?? []) {
    if (entry.type !== "blob") continue;
    if (prunePrefixes.some((prefix) => String(entry.path).startsWith(prefix))) {
      entries.push({ path: entry.path, mode: entry.mode ?? "100644", type: "blob", sha: null });
    }
  }
  const tree = await githubRequest({
    repo,
    token,
    method: "POST",
    path: "/git/trees",
    body: head ? { base_tree: head.treeSha, tree: entries } : { tree: entries },
  });
  const commit = await githubRequest({
    repo,
    token,
    method: "POST",
    path: "/git/commits",
    body: {
      message: message ?? `backup: snapshot ${snapshotId} (testnet volumes)`,
      tree: tree.sha,
      parents: head ? [head.commitSha] : [],
    },
  });
  if (head) {
    await githubRequest({
      repo,
      token,
      method: "PATCH",
      path: `/git/refs/heads/${branch}`,
      body: { sha: commit.sha, force: false },
    });
  } else {
    await githubRequest({
      repo,
      token,
      method: "POST",
      path: "/git/refs",
      body: { ref: `refs/heads/${branch}`, sha: commit.sha },
    });
  }
  return { commitSha: commit.sha, pruned: pruneIds };
}

export async function fetchGitHubBlob({ repo, token, sha }) {
  const data = await githubRequest({ repo, token, path: `/git/blobs/${sha}` });
  if (!data || data.encoding !== "base64") {
    throw new Error("GitHub blob response has an unexpected encoding.");
  }
  return Buffer.from(String(data.content ?? ""), "base64");
}

export async function getSnapshotFromGitHub({ repo, token, branch, snapshotId }) {
  await assertPrivateBackupRepo({ repo, token });
  const head = await getBranchTree({ repo, token, branch });
  if (!head) throw new Error("Backup repository branch has no commits.");
  const ids = listSnapshotIdsFromTree(head.entries);
  if (ids.length === 0) throw new Error("No backup snapshots found in the backup repository.");
  const selected = snapshotId || ids[ids.length - 1];
  if (!isSnapshotId(selected) || !ids.includes(selected)) {
    throw new Error(`Backup snapshot ${String(selected)} was not found.`);
  }
  const prefix = `snapshots/${selected}/`;
  const snapshotEntries = head.entries.filter((entry) => String(entry.path).startsWith(prefix) && entry.type === "blob");
  const allowed = new Set([MANIFEST_PATH, ...expectedBackupPaths()]);
  for (const entry of snapshotEntries) {
    const relative = String(entry.path).slice(prefix.length);
    if (!allowed.has(relative)) {
      throw new Error(`Snapshot ${selected} contains an unexpected file: ${relative}.`);
    }
  }
  const manifestSha = snapshotEntries.find((entry) => entry.path === `${prefix}${MANIFEST_PATH}`)?.sha;
  if (!manifestSha) throw new Error(`Snapshot ${selected} has no ${MANIFEST_PATH}.`);
  const manifestData = await fetchGitHubBlob({ repo, token, sha: manifestSha });
  let manifest;
  try {
    manifest = JSON.parse(manifestData.toString("utf8"));
  } catch {
    throw new Error(`Snapshot ${selected} manifest is not valid JSON.`);
  }
  const manifestErrors = validateManifest(manifest, selected);
  if (manifestErrors.length > 0) {
    throw new Error(`Snapshot manifest is invalid: ${manifestErrors.join(" ")}`);
  }
  const blobShas = new Map();
  for (const entry of snapshotEntries) {
    blobShas.set(String(entry.path).slice(prefix.length), entry.sha);
  }
  return {
    snapshotId: selected,
    manifest,
    commitSha: head.commitSha,
    blobSha(relativePath) {
      const sha = blobShas.get(relativePath);
      if (!sha) throw new Error(`Snapshot ${selected} is missing ${relativePath}.`);
      return sha;
    },
  };
}
