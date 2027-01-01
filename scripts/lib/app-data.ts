/**
 * Shared table definitions and canonical row hashing for the SQLite -> Postgres
 * migration and Postgres logical backup/restore checks.
 *
 * Hashes cover row content only (no connection strings, no logs). Row values
 * are normalized so SQLite numbers and Postgres BIGINT strings hash the same.
 */
import { createHash } from "node:crypto";

export const PGV_BACKUP_SCHEMA_VERSION = 1;

export const APP_TABLES = ["invoices", "demo_runs", "demo_ip_runs", "kv"] as const;
export type AppTable = (typeof APP_TABLES)[number];

export interface AppTableSpec {
  columns: readonly string[];
  bigintColumns: readonly string[];
}

export const APP_TABLE_SPECS: Record<AppTable, AppTableSpec> = {
  invoices: {
    columns: [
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
    bigintColumns: ["created_at", "proof_at", "paid_at", "served_at"],
  },
  demo_runs: {
    columns: ["id", "at", "invoice_id", "status", "error"],
    bigintColumns: ["id", "at"],
  },
  demo_ip_runs: {
    columns: ["ip_hash", "at"],
    bigintColumns: ["at"],
  },
  kv: {
    columns: ["key", "value"],
    bigintColumns: [],
  },
};

export type NormalizedRow = Record<string, string | null>;

function normalizeValue(table: AppTable, column: string, value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (APP_TABLE_SPECS[table].bigintColumns.includes(column)) {
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error(`${table}.${column}: non-finite number.`);
      if (!Number.isInteger(value)) throw new Error(`${table}.${column}: non-integer value.`);
      return String(value);
    }
    if (typeof value === "string") {
      if (!/^-?\d+$/.test(value)) throw new Error(`${table}.${column}: invalid integer string.`);
      return value;
    }
    throw new Error(`${table}.${column}: unsupported integer value.`);
  }
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  throw new Error(`${table}.${column}: unsupported value type ${typeof value}.`);
}

export const PG_INSERT_BATCH_SIZE = 100;

export function quotePgIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function appTableRef(table: AppTable, schema?: string): string {
  if (!schema) return quotePgIdent(table);
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error("Schema name is not safe.");
  return `${quotePgIdent(schema)}.${quotePgIdent(table)}`;
}

export interface PgClientLike {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** Insert normalized app rows in parameterized batches (default 100 rows per statement). */
export async function insertTableRows(
  client: PgClientLike,
  table: AppTable,
  rows: Record<string, unknown>[],
  options: { schema?: string; batchSize?: number } = {},
): Promise<number> {
  const batchSize = options.batchSize ?? PG_INSERT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize <= 0) throw new Error("Batch size must be a positive integer.");
  const columns = APP_TABLE_SPECS[table].columns;
  const target = appTableRef(table, options.schema);
  const columnSql = columns.map((column) => quotePgIdent(column)).join(", ");
  const normalized = rows.map((row) => normalizeRow(table, row));
  for (let start = 0; start < normalized.length; start += batchSize) {
    const chunk = normalized.slice(start, start + batchSize);
    const params: unknown[] = [];
    const valuesSql = chunk
      .map((row) => {
        const placeholders = columns.map((column) => {
          params.push(row[column]);
          return `$${params.length}`;
        });
        return `(${placeholders.join(", ")})`;
      })
      .join(", ");
    await client.query(`INSERT INTO ${target} (${columnSql}) VALUES ${valuesSql}`, params);
  }
  return normalized.length;
}

export function normalizeRow(table: AppTable, row: Record<string, unknown>): NormalizedRow {
  const out: NormalizedRow = {};
  for (const column of APP_TABLE_SPECS[table].columns) {
    out[column] = normalizeValue(table, column, row[column]);
  }
  return out;
}

/** Sorted normalized rows so ordering does not depend on SQLite/Postgres collation. */
export function normalizeAndSortRows(table: AppTable, rows: Record<string, unknown>[]): NormalizedRow[] {
  const normalized = rows.map((row) => normalizeRow(table, row));
  return normalized.sort((a, b) => {
    const left = JSON.stringify(a);
    const right = JSON.stringify(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

export function canonicalDigest(table: AppTable, rows: Record<string, unknown>[]): string {
  const hash = createHash("sha256");
  for (const row of normalizeAndSortRows(table, rows)) {
    hash.update(`${table}:${JSON.stringify(row)}\n`);
  }
  return hash.digest("hex");
}

export interface PgBackupTable {
  rowCount: number;
  sha256: string;
  rows: NormalizedRow[];
}

export interface PgBackupFile {
  schemaVersion: number;
  createdAt: string;
  testnetOnly: boolean;
  source: "postgres";
  tables: Record<AppTable, PgBackupTable>;
  dbLocksMigrated: false;
}

export function buildPgBackup(
  tableRows: Record<AppTable, Record<string, unknown>[]>,
  createdAt: Date = new Date(),
): PgBackupFile {
  const tables = {} as Record<AppTable, PgBackupTable>;
  for (const table of APP_TABLES) {
    const rows = normalizeAndSortRows(table, tableRows[table]);
    tables[table] = {
      rowCount: rows.length,
      sha256: canonicalDigest(table, rows),
      rows,
    };
  }
  return {
    schemaVersion: PGV_BACKUP_SCHEMA_VERSION,
    createdAt: createdAt.toISOString(),
    testnetOnly: true,
    source: "postgres",
    tables,
    dbLocksMigrated: false,
  };
}

/** Validate backup shape, testnet-only flag, counts and row digests. */
export function validatePgBackup(backup: unknown): string[] {
  const errors: string[] = [];
  if (!backup || typeof backup !== "object") return ["Backup is not a JSON object."];
  const candidate = backup as Partial<PgBackupFile>;
  if (candidate.schemaVersion !== PGV_BACKUP_SCHEMA_VERSION) {
    errors.push(`Backup schemaVersion is ${String(candidate.schemaVersion)}, expected ${PGV_BACKUP_SCHEMA_VERSION}.`);
  }
  if (candidate.testnetOnly !== true) errors.push("Backup testnetOnly is not true.");
  if (candidate.source !== "postgres") errors.push("Backup source is not postgres.");
  if (candidate.dbLocksMigrated !== false) errors.push("Backup must state dbLocksMigrated: false.");
  if (!Number.isFinite(Date.parse(String(candidate.createdAt ?? "")))) {
    errors.push("Backup createdAt is not a valid timestamp.");
  }
  const tables = candidate.tables;
  if (!tables || typeof tables !== "object") {
    errors.push("Backup tables are missing.");
    return errors;
  }
  for (const table of APP_TABLES) {
    const entry = tables[table];
    if (!entry || typeof entry !== "object") {
      errors.push(`Backup is missing table ${table}.`);
      continue;
    }
    if (!Array.isArray(entry.rows)) {
      errors.push(`Backup table ${table} has no rows array.`);
      continue;
    }
    if (!Number.isInteger(entry.rowCount) || entry.rowCount < 0) {
      errors.push(`Backup table ${table} has an invalid rowCount.`);
    } else if (entry.rowCount !== entry.rows.length) {
      errors.push(`Backup table ${table} rowCount ${entry.rowCount} does not match ${entry.rows.length} rows.`);
    }
    if (!/^[0-9a-f]{64}$/.test(String(entry.sha256 ?? ""))) {
      errors.push(`Backup table ${table} has an invalid sha256.`);
    }
    try {
      const digest = canonicalDigest(
        table,
        entry.rows.map((row) => {
          if (!row || typeof row !== "object") throw new Error("row is not an object");
          return row as Record<string, unknown>;
        }),
      );
      if (digest !== entry.sha256) errors.push(`Backup table ${table} digest does not match its rows.`);
    } catch (error) {
      errors.push(`Backup table ${table} rows are invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const key of Object.keys(tables)) {
    if (!(APP_TABLES as readonly string[]).includes(key)) {
      errors.push(`Backup has an unexpected table: ${key}.`);
    }
  }
  return errors;
}

export const PG_OFFSITE_MANIFEST_SCHEMA_VERSION = 1;

export interface PgOffsiteManifest {
  schemaVersion: number;
  snapshotId: string;
  createdAt: string;
  testnetOnly: true;
  source: "postgres";
  dbLocksMigrated: false;
  encrypted?: true;
  backup: {
    path: "backup.json";
    bytes: number;
    sha256: string;
    tables: Record<AppTable, { rowCount: number; sha256: string }>;
  };
}

export function buildPgOffsiteManifest({
  snapshotId,
  backup,
  bytes,
  sha256,
  encrypted = false,
}: {
  snapshotId: string;
  backup: PgBackupFile;
  bytes: number;
  sha256: string;
  encrypted?: boolean;
}): PgOffsiteManifest {
  const tables = {} as Record<AppTable, { rowCount: number; sha256: string }>;
  for (const table of APP_TABLES) {
    tables[table] = {
      rowCount: backup.tables[table].rowCount,
      sha256: backup.tables[table].sha256,
    };
  }
  return {
    schemaVersion: PG_OFFSITE_MANIFEST_SCHEMA_VERSION,
    snapshotId,
    createdAt: backup.createdAt,
    testnetOnly: true,
    source: "postgres",
    dbLocksMigrated: false,
    ...(encrypted ? { encrypted: true as const } : {}),
    backup: {
      path: "backup.json",
      bytes,
      sha256,
      tables,
    },
  };
}

/** Validate an offsite Postgres backup manifest and optionally compare it with the backup JSON. */
export function validatePgOffsiteManifest(manifest: unknown, backup?: PgBackupFile): string[] {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== "object") return ["Manifest is not a JSON object."];
  const candidate = manifest as Partial<PgOffsiteManifest>;
  if (candidate.schemaVersion !== PG_OFFSITE_MANIFEST_SCHEMA_VERSION) {
    errors.push(
      `Manifest schemaVersion is ${String(candidate.schemaVersion)}, expected ${PG_OFFSITE_MANIFEST_SCHEMA_VERSION}.`,
    );
  }
  if (typeof candidate.snapshotId !== "string" || !/^\d{8}T\d{6}Z$/.test(candidate.snapshotId)) {
    errors.push("Manifest snapshotId is invalid.");
  }
  if (!Number.isFinite(Date.parse(String(candidate.createdAt ?? "")))) {
    errors.push("Manifest createdAt is not a valid timestamp.");
  }
  if (candidate.testnetOnly !== true) errors.push("Manifest testnetOnly is not true.");
  if (candidate.source !== "postgres") errors.push("Manifest source is not postgres.");
  if (candidate.dbLocksMigrated !== false) errors.push("Manifest must state dbLocksMigrated: false.");
  if (candidate.encrypted !== undefined && candidate.encrypted !== true) {
    errors.push("Manifest encrypted must be true when present.");
  }
  const entry = candidate.backup;
  if (!entry || typeof entry !== "object") {
    errors.push("Manifest backup entry is missing.");
    return errors;
  }
  if (entry.path !== "backup.json") errors.push("Manifest backup path must be backup.json.");
  if (!Number.isInteger(entry.bytes) || entry.bytes < 0) {
    errors.push("Manifest backup bytes is not a non-negative integer.");
  }
  if (!/^[0-9a-f]{64}$/.test(String(entry.sha256 ?? ""))) {
    errors.push("Manifest backup sha256 is invalid.");
  }
  const tables = entry.tables;
  if (!tables || typeof tables !== "object") {
    errors.push("Manifest backup tables are missing.");
    return errors;
  }
  for (const table of APP_TABLES) {
    const tableEntry = tables[table];
    if (!tableEntry || typeof tableEntry !== "object") {
      errors.push(`Manifest is missing table ${table}.`);
      continue;
    }
    if (!Number.isInteger(tableEntry.rowCount) || tableEntry.rowCount < 0) {
      errors.push(`Manifest table ${table} has an invalid rowCount.`);
    }
    if (!/^[0-9a-f]{64}$/.test(String(tableEntry.sha256 ?? ""))) {
      errors.push(`Manifest table ${table} has an invalid sha256.`);
    }
    if (backup) {
      if (tableEntry.rowCount !== backup.tables[table].rowCount) {
        errors.push(`Manifest table ${table} rowCount does not match the backup.`);
      }
      if (tableEntry.sha256 !== backup.tables[table].sha256) {
        errors.push(`Manifest table ${table} digest does not match the backup.`);
      }
    }
  }
  for (const key of Object.keys(tables)) {
    if (!(APP_TABLES as readonly string[]).includes(key)) {
      errors.push(`Manifest has an unexpected table: ${key}.`);
    }
  }
  if (candidate.createdAt && backup && candidate.createdAt !== backup.createdAt) {
    errors.push("Manifest createdAt does not match the backup.");
  }
  return errors;
}

/** Add a search_path option to a Postgres URL for a validated schema name. */
export function scopedDatabaseUrl(databaseUrl: string, schema: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error("Schema name is not safe.");
  const url = new URL(databaseUrl);
  const existing = url.searchParams.get("options");
  url.searchParams.set("options", existing ? `${existing} -c search_path=${schema}` : `-c search_path=${schema}`);
  return url.toString();
}
