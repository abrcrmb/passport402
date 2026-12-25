/** Live Stellar testnet asset report from Horizon. No mocks, no fallback data. */
const HORIZON = "https://horizon-testnet.stellar.org";
const DEFAULT_ASSET = "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DEFAULT_ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const FETCH_TIMEOUT_MS = 8000;

export interface AssetReport {
  asset: string;
  network: "testnet";
  source: "horizon-testnet.stellar.org";
  fetchedAt: string;
  exists: boolean;
  issuer: {
    account: string;
    homeDomain: string | null;
    flags: {
      authRequired: boolean;
      authRevocable: boolean;
      authImmutable: boolean;
      authClawbackEnabled: boolean;
    } | null;
  };
  trustlines: {
    sample: Array<{ account: string; balance: string }>;
    count: number | null;
  };
  lastPaymentAt: string | null;
  notes: string[];
}

interface HorizonAssetRecord {
  asset_code?: string;
  asset_issuer?: string;
  amount?: string;
  num_accounts?: number;
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_immutable?: boolean;
    auth_clawback_enabled?: boolean;
  };
}

interface HorizonAccountRecord {
  account_id?: string;
  home_domain?: string;
  sequence?: string;
  subentry_count?: number;
  thresholds?: { low_threshold?: number; med_threshold?: number; high_threshold?: number };
  signers?: Array<{ key?: string; weight?: number; type?: string }>;
  flags?: {
    auth_required?: boolean;
    auth_revocable?: boolean;
    auth_immutable?: boolean;
    auth_clawback_enabled?: boolean;
  };
  balances?: Array<{
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
    balance?: string;
  }>;
}


interface HorizonPaymentRecord {
  type?: string;
  asset_code?: string;
  asset_issuer?: string;
  created_at?: string;
}

interface HorizonCollection<T> {
  _embedded?: { records?: T[] };
}

async function getJson<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Horizon ${response.status}`);
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseAssetParam(input: string | null): { code: string; issuer: string } | null {
  const raw = (input || DEFAULT_ASSET).trim();
  const match = /^([A-Za-z0-9]{1,12}):(G[A-Z2-7]{55})$/.exec(raw);
  if (!match) return null;
  return { code: match[1]!, issuer: match[2]! };
}

export async function getAssetReport(assetParam: string | null): Promise<AssetReport> {
  const parsed = parseAssetParam(assetParam);
  const fetchedAt = new Date().toISOString();
  const notes: string[] = [];

  if (!parsed) {
    return {
      asset: assetParam ?? "",
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      fetchedAt,
      exists: false,
      issuer: { account: "", homeDomain: null, flags: null },
      trustlines: { sample: [], count: null },
      lastPaymentAt: null,
      notes: ["Invalid asset format. Use CODE:ISSUER."],
    };
  }

  const { code, issuer } = parsed;
  const key = `${code}:${issuer}`;

  const [assetRes, accountRes, holdersRes, paymentsRes] = await Promise.all([
    getJson<HorizonCollection<HorizonAssetRecord>>(
      `${HORIZON}/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${encodeURIComponent(issuer)}&limit=1`,
    ),
    getJson<HorizonAccountRecord>(`${HORIZON}/accounts/${encodeURIComponent(issuer)}`),
    getJson<HorizonCollection<HorizonAccountRecord>>(
      `${HORIZON}/accounts?asset=${encodeURIComponent(`${code}:${issuer}`)}&limit=3&order=desc`,
    ),
    getJson<HorizonCollection<HorizonPaymentRecord>>(`${HORIZON}/payments?limit=50&order=desc`),
  ]);

  const assetRecord = assetRes?._embedded?.records?.[0];
  if (!assetRes) notes.push("Asset lookup failed.");
  else if (!assetRecord) notes.push("Asset not found on Horizon.");

  if (!accountRes) notes.push("Issuer account lookup failed or account not found.");
  if (!holdersRes) notes.push("Trustline sample lookup failed.");

  const flags = accountRes?.flags ?? assetRecord?.flags;
  const sample = (holdersRes?._embedded?.records ?? []).map((account) => {
    const balance = (account.balances ?? []).find(
      (entry) => entry.asset_code === code && entry.asset_issuer === issuer,
    );
    return { account: account.account_id ?? "", balance: balance?.balance ?? "0" };
  });

  const lastPayment = (paymentsRes?._embedded?.records ?? []).find(
    (record) =>
      record.type === "payment" && record.asset_code === code && record.asset_issuer === issuer,
  );
  if (!paymentsRes) notes.push("Recent payments lookup failed.");
  else if (!lastPayment) notes.push("No recent payment in the last 50 network payments.");
  if (assetRecord && typeof assetRecord.num_accounts !== "number") {
    notes.push("Trustline count is not reported by Horizon for this asset.");
  }

  return {
    asset: key,
    network: "testnet",
    source: "horizon-testnet.stellar.org",
    fetchedAt,
    exists: Boolean(assetRecord),
    issuer: {
      account: issuer,
      homeDomain: accountRes?.home_domain ?? null,
      flags: flags
        ? {
            authRequired: Boolean(flags.auth_required),
            authRevocable: Boolean(flags.auth_revocable),
            authImmutable: Boolean(flags.auth_immutable),
            authClawbackEnabled: Boolean(flags.auth_clawback_enabled),
          }
        : null,
    },
    trustlines: {
      sample,
      count: typeof assetRecord?.num_accounts === "number" ? assetRecord.num_accounts : null,
    },
    lastPaymentAt: lastPayment?.created_at ?? null,
    notes,
  };
}

export interface AccountSummary {
  account: string;
  network: "testnet";
  source: "horizon-testnet.stellar.org";
  fetchedAt: string;
  exists: boolean;
  sequence: string | null;
  subentryCount: number | null;
  homeDomain: string | null;
  flags: {
    authRequired: boolean;
    authRevocable: boolean;
    authImmutable: boolean;
    authClawbackEnabled: boolean;
  } | null;
  balances: Array<{ asset: string; balance: string }>;
  signers: {
    thresholdLow: number | null;
    thresholdMedium: number | null;
    thresholdHigh: number | null;
    masterWeight: number | null;
    count: number | null;
  };
  notes: string[];
}

const ACCOUNT_RE = /^G[A-Z2-7]{55}$/;

/** Live Stellar testnet account summary from Horizon. No mocks, no fallback data. */
export async function getAccountSummary(accountParam: string | null): Promise<AccountSummary> {
  const raw = (accountParam || DEFAULT_ACCOUNT).trim();
  const fetchedAt = new Date().toISOString();
  const notes: string[] = [];
  const emptySigners = {
    thresholdLow: null,
    thresholdMedium: null,
    thresholdHigh: null,
    masterWeight: null,
    count: null,
  };
  if (!ACCOUNT_RE.test(raw)) {
    return {
      account: raw,
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      fetchedAt,
      exists: false,
      sequence: null,
      subentryCount: null,
      homeDomain: null,
      flags: null,
      balances: [],
      signers: emptySigners,
      notes: ["Invalid account format. Use a Stellar G... address."],
    };
  }

  const record = await getJson<HorizonAccountRecord>(
    `${HORIZON}/accounts/${encodeURIComponent(raw)}`,
  );
  if (!record) {
    notes.push("Account lookup failed or account not found on Horizon.");
    return {
      account: raw,
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      fetchedAt,
      exists: false,
      sequence: null,
      subentryCount: null,
      homeDomain: null,
      flags: null,
      balances: [],
      signers: emptySigners,
      notes,
    };
  }

  const flags = record.flags;
  const master = (record.signers ?? []).find((signer) => signer.key === raw);
  return {
    account: raw,
    network: "testnet",
    source: "horizon-testnet.stellar.org",
    fetchedAt,
    exists: true,
    sequence: record.sequence ?? null,
    subentryCount: typeof record.subentry_count === "number" ? record.subentry_count : null,
    homeDomain: record.home_domain ?? null,
    flags: flags
      ? {
          authRequired: Boolean(flags.auth_required),
          authRevocable: Boolean(flags.auth_revocable),
          authImmutable: Boolean(flags.auth_immutable),
          authClawbackEnabled: Boolean(flags.auth_clawback_enabled),
        }
      : null,
    balances: (record.balances ?? []).map((entry) => ({
      asset:
        entry.asset_type === "native"
          ? "XLM"
          : `${entry.asset_code ?? "?"}:${entry.asset_issuer ?? "?"}`,
      balance: entry.balance ?? "0",
    })),
    signers: {
      thresholdLow: record.thresholds?.low_threshold ?? null,
      thresholdMedium: record.thresholds?.med_threshold ?? null,
      thresholdHigh: record.thresholds?.high_threshold ?? null,
      masterWeight: typeof master?.weight === "number" ? master.weight : null,
      count: Array.isArray(record.signers) ? record.signers.length : null,
    },
    notes,
  };
}

export interface LatestLedger {
  network: "testnet";
  source: "horizon-testnet.stellar.org";
  fetchedAt: string;
  exists: boolean;
  ledger: {
    sequence: number | null;
    hash: string | null;
    closedAt: string | null;
    protocolVersion: number | null;
    baseFeeStroops: number | null;
    baseReserveStroops: number | null;
    maxTxSetSize: number | null;
    operationCount: number | null;
    successfulTransactionCount: number | null;
    failedTransactionCount: number | null;
  } | null;
  notes: string[];
}

interface HorizonLedgerRecord {
  id?: string;
  hash?: string;
  sequence?: number | string;
  closed_at?: string;
  protocol_version?: number;
  base_fee_in_stroops?: number;
  base_reserve_in_stroops?: number;
  max_tx_set_size?: number;
  operation_count?: number;
  successful_transaction_count?: number;
  failed_transaction_count?: number;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Live latest closed Stellar testnet ledger from Horizon. No mocks, no fallback data. */
export async function getLatestLedger(): Promise<LatestLedger> {
  const fetchedAt = new Date().toISOString();
  const collection = await getJson<HorizonCollection<HorizonLedgerRecord>>(
    `${HORIZON}/ledgers?order=desc&limit=1`,
  );
  if (!collection) {
    return {
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      fetchedAt,
      exists: false,
      ledger: null,
      notes: ["Latest ledger lookup failed on Horizon."],
    };
  }
  const record = collection._embedded?.records?.[0];
  if (!record) {
    return {
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      fetchedAt,
      exists: false,
      ledger: null,
      notes: ["Horizon returned no ledger."],
    };
  }
  return {
    network: "testnet",
    source: "horizon-testnet.stellar.org",
    fetchedAt,
    exists: true,
    ledger: {
      sequence: numberOrNull(record.sequence),
      hash: stringOrNull(record.hash) ?? stringOrNull(record.id),
      closedAt: stringOrNull(record.closed_at),
      protocolVersion: numberOrNull(record.protocol_version),
      baseFeeStroops: numberOrNull(record.base_fee_in_stroops),
      baseReserveStroops: numberOrNull(record.base_reserve_in_stroops),
      maxTxSetSize: numberOrNull(record.max_tx_set_size),
      operationCount: numberOrNull(record.operation_count),
      successfulTransactionCount: numberOrNull(record.successful_transaction_count),
      failedTransactionCount: numberOrNull(record.failed_transaction_count),
    },
    notes: [],
  };
}

export const DEFAULT_ASSET_KEY = DEFAULT_ASSET;
export const DEFAULT_ACCOUNT_KEY = DEFAULT_ACCOUNT;
