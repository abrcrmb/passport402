#!/usr/bin/env tsx
/**
 * Low-frequency chain-to-database receipt audit (testnet only).
 *
 * Reads the newest Postgres offsite snapshot, then checks a bounded sample of
 * served invoices against Arbitrum and Stellar transaction data. Alerts on
 * missing, failed or mismatched transactions. Never prints the repository token,
 * webhook secrets or row payloads.
 *
 * Usage:
 *   BACKUP_REPO=... BACKUP_REPO_TOKEN=... ALERT_WEBHOOK_URL=... \
 *     npx tsx scripts/chain-db-audit.ts [--sample N] [--dry-run] [--test]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
const { fetchGitHubBlob, getBranchTree, listSnapshotIdsFromTree, requireEnv } = backupStore as {
  fetchGitHubBlob: (input: { repo: string; token: string; sha: string }) => Promise<Buffer>;
  getBranchTree: (input: { repo: string; token: string; branch: string }) => Promise<{ entries: TreeEntry[] } | null>;
  listSnapshotIdsFromTree: (entries: TreeEntry[], prefix?: string) => string[];
  requireEnv: (env: NodeJS.ProcessEnv, names: string[]) => void;
};
const { sendOpsAlert } = opsAlert as {
  sendOpsAlert: (input: { webhookUrl: string; webhookAuth?: string; payload: unknown }) => Promise<{ status: number }>;
};

export interface AuditInvoiceRow {
  id: string;
  status?: string | null;
  resource?: string | null;
  base_tx?: string | null;
  stellar_tx?: string | null;
}

export interface AuditIssue {
  invoiceId: string;
  code: string;
  message: string;
}

export interface AuditResult {
  ok: boolean;
  eligible: number;
  checked: number;
  issues: AuditIssue[];
}

export interface AuditOptions {
  fetchImpl?: typeof fetch;
  rpcUrl?: string;
  horizonUrl?: string;
  router?: string;
  limit?: number;
}

const DEFAULT_RPC = "https://sepolia-rollup.arbitrum.io/rpc";
const DEFAULT_HORIZON = "https://horizon-testnet.stellar.org";
const DEFAULT_SAMPLE = 25;

function normalizeTx(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text || null;
}

export function validateAuditSnapshot(input: {
  snapshotId: string;
  manifest: unknown;
  backup: PgBackupFile;
  backupBytes: Buffer;
}): string[] {
  const { snapshotId, manifest, backup, backupBytes } = input;
  const errors = [...validatePgOffsiteManifest(manifest, backup), ...validatePgBackup(backup)];
  const info =
    manifest && typeof manifest === "object"
      ? (manifest as { snapshotId?: unknown; backup?: { bytes?: unknown; sha256?: unknown } })
      : {};
  if (info.snapshotId !== snapshotId) errors.push("Manifest snapshotId does not match the snapshot.");
  if (info.backup && typeof info.backup === "object") {
    if (info.backup.bytes !== backupBytes.length) {
      errors.push(`Backup size ${backupBytes.length} does not match manifest ${String(info.backup.bytes)}.`);
    }
    const digest = createHash("sha256").update(backupBytes).digest("hex");
    if (info.backup.sha256 !== digest) {
      errors.push(`Backup SHA-256 ${digest.slice(0, 12)} does not match manifest ${String(info.backup.sha256).slice(0, 12)}.`);
    }
  }
  return errors;
}

export async function auditSnapshotInvoices(
  rows: AuditInvoiceRow[],
  options: AuditOptions = {},
): Promise<AuditResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rpcUrl = options.rpcUrl ?? DEFAULT_RPC;
  const horizonUrl = (options.horizonUrl ?? DEFAULT_HORIZON).replace(/\/+$/, "");
  const router = (options.router ?? "").toLowerCase();
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? DEFAULT_SAMPLE)));
  const served = rows.filter((row) => row.status === "served");
  const selected = served.slice(0, limit);
  const issues: AuditIssue[] = [];

  for (const row of selected) {
    const baseTx = normalizeTx(row.base_tx);
    const stellarTx = normalizeTx(row.stellar_tx)?.replace(/^0x/i, "") ?? null;
    if (!baseTx && !stellarTx) {
      issues.push({
        invoiceId: row.id,
        code: "missing_payment_tx",
        message: "Served invoice has no Arbitrum or Stellar transaction hash.",
      });
      continue;
    }
    if (baseTx) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(baseTx)) {
        issues.push({ invoiceId: row.id, code: "invalid_base_tx", message: "Arbitrum transaction hash is invalid." });
      } else {
        try {
          const response = await fetchImpl(rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "eth_getTransactionReceipt",
              params: [baseTx],
            }),
            signal: AbortSignal.timeout(12_000),
          });
          if (!response.ok) {
            issues.push({
              invoiceId: row.id,
              code: "arb_rpc_http",
              message: `Arbitrum RPC returned HTTP ${response.status}.`,
            });
          } else {
            const body = (await response.json().catch(() => null)) as {
              error?: unknown;
              result?: { status?: string; to?: string | null } | null;
            } | null;
            const receipt = body?.result;
            if (body?.error) {
              issues.push({ invoiceId: row.id, code: "arb_rpc_error", message: "Arbitrum RPC returned an error." });
            } else if (!receipt) {
              issues.push({
                invoiceId: row.id,
                code: "arb_tx_missing",
                message: "Arbitrum transaction receipt was not found.",
              });
            } else if (receipt.status !== "0x1") {
              issues.push({
                invoiceId: row.id,
                code: "arb_tx_failed",
                message: `Arbitrum transaction status is ${String(receipt.status)}.`,
              });
            } else if (router && String(receipt.to ?? "").toLowerCase() !== router) {
              issues.push({
                invoiceId: row.id,
                code: "arb_tx_router_mismatch",
                message: "Arbitrum transaction target does not match PassportRouter.",
              });
            }
          }
        } catch (error) {
          issues.push({
            invoiceId: row.id,
            code: "arb_rpc_error",
            message: `Arbitrum RPC request failed: ${error instanceof Error ? error.message.slice(0, 120) : "unknown error"}.`,
          });
        }
      }
      if (!stellarTx) {
        issues.push({
          invoiceId: row.id,
          code: "missing_stellar_tx",
          message: "Cross-chain served invoice has no Stellar settlement transaction hash.",
        });
      }
    }
    if (stellarTx) {
      if (!/^[0-9a-fA-F]{64}$/.test(stellarTx)) {
        issues.push({ invoiceId: row.id, code: "invalid_stellar_tx", message: "Stellar transaction hash is invalid." });
      } else {
        try {
          const response = await fetchImpl(`${horizonUrl}/transactions/${stellarTx}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(12_000),
          });
          if (response.status === 404) {
            issues.push({
              invoiceId: row.id,
              code: "stellar_tx_missing",
              message: "Stellar transaction was not found on Horizon.",
            });
          } else if (!response.ok) {
            issues.push({
              invoiceId: row.id,
              code: "stellar_http",
              message: `Stellar Horizon returned HTTP ${response.status}.`,
            });
          } else {
            const body = (await response.json().catch(() => null)) as { successful?: unknown } | null;
            if (body?.successful !== true) {
              issues.push({
                invoiceId: row.id,
                code: "stellar_tx_failed",
                message: "Stellar transaction is not successful.",
              });
            }
          }
        } catch (error) {
          issues.push({
            invoiceId: row.id,
            code: "stellar_http",
            message: `Stellar Horizon request failed: ${error instanceof Error ? error.message.slice(0, 120) : "unknown error"}.`,
          });
        }
      }
    }
  }
  return { ok: issues.length === 0, eligible: served.length, checked: selected.length, issues };
}

export function buildAuditAlertPayload(
  result: AuditResult,
  snapshotId: string | null,
  { test = false, nowMs = Date.now() }: { test?: boolean; nowMs?: number } = {},
) {
  if (test) {
    return {
      event: "chain_db_audit_test",
      test: true,
      generatedAt: new Date(nowMs).toISOString(),
      count: 0,
      issues: [],
      text: "Passport 402: test chain-to-DB audit alert. No audit issue.",
    };
  }
  const lines = result.issues.map((issue) => `- ${issue.invoiceId}: ${issue.message}`).join("\n");
  return {
    event: "chain_db_audit",
    generatedAt: new Date(nowMs).toISOString(),
    count: result.issues.length,
    snapshotId,
    eligible: result.eligible,
    checked: result.checked,
    issues: result.issues,
    text: `Passport 402: chain-to-DB audit issues${snapshotId ? ` (${snapshotId})` : ""}\n${lines}`,
  };
}

async function main() {
  const args = process.argv.slice(2);
  function arg(name: string): string | undefined {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  }
  if (args.includes("-h") || args.includes("--help")) {
    console.log(
      "Usage: BACKUP_REPO=... BACKUP_REPO_TOKEN=... npx tsx scripts/chain-db-audit.ts [--sample N] [--dry-run] [--test]",
    );
    return;
  }
  const dryRun = args.includes("--dry-run");
  const test = args.includes("--test");
  const env = process.env;
  const webhookUrl = (env.ALERT_WEBHOOK_URL ?? "").trim();
  const webhookAuth = (env.ALERT_WEBHOOK_AUTH ?? "").trim();
  if (test) {
    const payload = buildAuditAlertPayload(
      { ok: true, eligible: 0, checked: 0, issues: [] },
      null,
      { test: true },
    );
    if (dryRun) {
      console.log("[chain-db-audit] DRY RUN test alert; no alert sent.");
      return;
    }
    const sent = await sendOpsAlert({ webhookUrl, webhookAuth, payload });
    console.log(`[chain-db-audit] TEST ALERT SENT: HTTP ${sent.status}.`);
    return;
  }

  const sampleText = arg("--sample") ?? env.AUDIT_SAMPLE_SIZE;
  const sample = Number.isFinite(Number(sampleText)) && Number(sampleText) > 0 ? Number(sampleText) : DEFAULT_SAMPLE;
  let snapshotId: string | null = null;
  let result: AuditResult;
  try {
    requireEnv(env, ["BACKUP_REPO", "BACKUP_REPO_TOKEN"]);
    const repo = String(env.BACKUP_REPO);
    const token = String(env.BACKUP_REPO_TOKEN);
    const branch = env.BACKUP_BRANCH || "main";
    const head = await getBranchTree({ repo, token, branch });
    const ids = head ? listSnapshotIdsFromTree(head.entries, "pg-snapshots") : [];
    snapshotId = ids[ids.length - 1] ?? null;
    if (!head || !snapshotId) throw new Error("No Postgres backup snapshots were found.");
    const prefix = `pg-snapshots/${snapshotId}/`;
    const shaFor = (name: string) =>
      head.entries.find((entry) => entry.type === "blob" && entry.path === `${prefix}${name}`)?.sha;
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
      const key = (env.BACKUP_ENCRYPTION_KEY ?? "").trim();
      if (!key) throw new Error(`Snapshot ${snapshotId} is encrypted; BACKUP_ENCRYPTION_KEY is required.`);
      plainBackupBytes = decryptBackupBytes(backupBytes, key);
    }
    let backup: PgBackupFile;
    try {
      backup = JSON.parse(plainBackupBytes.toString("utf8")) as PgBackupFile;
    } catch {
      throw new Error(`Snapshot ${snapshotId} backup is not valid JSON.`);
    }
    const errors = validateAuditSnapshot({ snapshotId, manifest, backup, backupBytes });
    if (errors.length > 0) throw new Error(`Snapshot backup is invalid: ${errors.join(" ")}`);
    const deployment = JSON.parse(
      readFileSync(new URL("../deployments/testnet.json", import.meta.url), "utf8"),
    ) as { arbitrumSepolia?: { router?: string } };
    result = await auditSnapshotInvoices(backup.tables.invoices.rows as unknown as AuditInvoiceRow[], {
      fetchImpl: globalThis.fetch,
      rpcUrl: env.ARBITRUM_RPC_URL || DEFAULT_RPC,
      horizonUrl: env.HORIZON_URL || DEFAULT_HORIZON,
      router: env.AUDIT_ROUTER || deployment.arbitrumSepolia?.router || "",
      limit: sample,
    });
  } catch (error) {
    result = {
      ok: false,
      eligible: 0,
      checked: 0,
      issues: [
        {
          invoiceId: "snapshot",
          code: "audit_setup_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
  if (result.ok) {
    console.log(
      `[chain-db-audit] OK snapshot=${snapshotId} eligible=${result.eligible} checked=${result.checked} issues=0`,
    );
    return;
  }
  for (const issue of result.issues) console.error(`[chain-db-audit] ISSUE ${issue.invoiceId}: ${issue.message}`);
  if (dryRun) {
    console.error("[chain-db-audit] DRY RUN: no alert sent.");
    process.exitCode = 1;
    return;
  }
  try {
    const payload = buildAuditAlertPayload(result, snapshotId);
    const sent = await sendOpsAlert({ webhookUrl, webhookAuth, payload });
    console.log(`[chain-db-audit] ALERT SENT: ${payload.count} issue(s), HTTP ${sent.status}.`);
  } catch (error) {
    console.error(`[chain-db-audit] ALERT FAILED: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
