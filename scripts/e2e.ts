/**
 * Passport 402 e2e: full testnet flow against a running seller.
 *
 * Run twice in a row:
 *   npm run e2e -- --url https://web-production-809eb8a8.up.railway.app
 *   npm run e2e -- --url https://web-production-809eb8a8.up.railway.app
 * Default URL: E2E_BASE_URL or http://localhost:3000.
 *
 * Each run checks:
 *   1. Free call -> 402 with a valid PAYMENT-REQUIRED challenge (passport scheme, 0.25 USDC).
 *   2. Paid call with passportFetch -> Arbitrum Sepolia pay() -> LayerZero -> Stellar settlement -> 200 live report.
 *   3. Receipt JSON has status served, baseTx, stellarTx and 3 links; seller USDC +0.25.
 *   4. Duplicate invoice: simulate pay() again with the same invoiceId -> reverts with InvoiceUsed; used(id) is true.
 *   5. Idempotent paid retry: resend the paid proof -> 200 with the same body, no new payment.
 *   6. Wrong proof rejection: unknown invoice -> 402; unpaid invoice proof -> 202, receipt proof_received, not 200.
 *   7. Append one proof line to docs/evidence.md and one measured row to docs/cost-latency.md.
 *
 * Needs DEMO_AGENT_PRIVATE_KEY (testnet only). Never prints a secret. Exits 1 on failure.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeAbiParameters, formatUnits, http, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  createProof,
  decodePaymentRequired,
  encodeProof,
} from "../packages/sdk/src/challenge.ts";
import { passportFetch } from "../packages/sdk/src/client.ts";
import {
  DEFAULT_ARBITRUM_RPC_URL,
  ROUTER_ABI,
  createEvmPublicClient,
  readEthFloat,
  readInvoiceUsed,
} from "../packages/sdk/src/evm.ts";
import { loadDeployment } from "../packages/sdk/src/deployment.ts";
import { createStellarReaderFromDeployment } from "../packages/sdk/src/stellar.ts";
import type { Hex } from "../packages/sdk/src/types.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidencePath = resolve(root, "docs/evidence.md");
const costPath = resolve(root, "docs/cost-latency.md");

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const LZ_SCAN_API = "https://scan-testnet.layerzero-api.com/v1/messages/tx";
const USDC_ISSUER_FALLBACK = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const PRICE6 = 250_000n; // 0.25 USDC at 6 dp
const PRICE7 = 2_500_000n; // 0.25 USDC at 7 dp

const INVOICE_PAID_TOPIC = keccak256(toHex("InvoicePaid(bytes32,address,string,uint64,bytes32)"));

const PAY_ABI = [
  ...ROUTER_ABI,
  { type: "error", name: "InvoiceUsed", inputs: [] },
] as const;

type PublicClient = ReturnType<typeof createEvmPublicClient>;

interface HorizonAccount {
  balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[];
}

interface HorizonTransaction {
  successful: boolean;
  fee_charged: string;
  ledger: number;
  created_at: string;
  source_account: string;
}

interface Receipt {
  invoiceId?: string;
  status?: string;
  baseTx?: string | null;
  lzGuid?: string | null;
  stellarTx?: string | null;
  links?: { base?: string | null; lzScan?: string | null; stellar?: string | null };
  payload?: unknown;
}

interface RunContext {
  arbLink?: string;
  lzLink?: string;
  stellarLink?: string;
}

function loadEnv(): void {
  const envPath = resolve(root, ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

function redactSecrets(text: string): string {
  let out = text;
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "STELLAR_DEPLOY_SECRET",
    "DEMO_AGENT_PRIVATE_KEY",
    "OPERATOR_STELLAR_SECRET",
  ]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function argValue(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function trim(value: bigint, decimals: number, places: number): string {
  const text = formatUnits(value, decimals);
  if (!text.includes(".")) return text;
  const [whole, frac] = text.split(".");
  const kept = (frac ?? "").slice(0, places).replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : (whole ?? "0");
}

function parseUnits7(text: string): bigint {
  const [whole, frac = ""] = text.split(".");
  const frac7 = (frac + "0000000").slice(0, 7);
  return BigInt(whole || "0") * 10_000_000n + BigInt(frac7);
}

function seconds(toMs: number, fromMs: number): string {
  return ((toMs - fromMs) / 1000).toFixed(1);
}

function appendEvidence(line: string): void {
  const current = existsSync(evidencePath) ? readFileSync(evidencePath, "utf8") : "";
  const prefix = current.length === 0 ? "" : current.endsWith("\n") ? "" : "\n";
  writeFileSync(evidencePath, `${current}${prefix}${line}\n`);
}

function appendCostRow(row: string): void {
  const marker = "<!-- e2e-rows -->";
  const header =
    "| Date (UTC) | Run | Arb gas fee (ETH) | LZ fee (ETH) | Paid to settled (s) | Stellar fee (XLM) | End-to-end (s) | Links |\n" +
    "|---|---|---|---|---|---|---|---|\n";
  if (!existsSync(costPath)) {
    writeFileSync(costPath, `# Measured cost and latency\n\n${header}${row}\n${marker}\n`);
    return;
  }
  const current = readFileSync(costPath, "utf8");
  if (!current.includes(marker)) {
    const prefix = current.endsWith("\n") ? "" : "\n";
    writeFileSync(costPath, `${current}${prefix}\n${header}${row}\n${marker}\n`);
    return;
  }
  writeFileSync(costPath, current.replace(marker, `${row}\n${marker}`));
}

async function getSellerUsdc7(seller: string, issuer: string): Promise<bigint> {
  const response = await fetch(`${HORIZON_URL}/accounts/${seller}`, {
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`Horizon account request failed (HTTP ${response.status}).`);
  const account = (await response.json()) as HorizonAccount;
  const line = account.balances.find(
    (entry) =>
      entry.asset_type === "credit_alphanum4" &&
      entry.asset_code === "USDC" &&
      entry.asset_issuer === issuer,
  );
  if (!line) throw new Error(`Seller ${seller} has no test USDC trustline.`);
  return parseUnits7(line.balance);
}

async function getHorizonTransaction(hash: string): Promise<HorizonTransaction> {
  const response = await fetch(`${HORIZON_URL}/transactions/${hash}`, {
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) {
    throw new Error(`Horizon transaction ${hash} request failed (HTTP ${response.status}).`);
  }
  return (await response.json()) as HorizonTransaction;
}

async function getLzScanMessage(txHash: string): Promise<{ guid?: string; status?: string } | null> {
  try {
    const response = await fetch(`${LZ_SCAN_API}/${txHash}`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      data?: { guid?: string; status?: { name?: string } }[];
    };
    const message = payload.data?.[0];
    if (!message) return null;
    return { ...(message.guid ? { guid: message.guid } : {}), ...(message.status?.name ? { status: message.status.name } : {}) };
  } catch {
    return null;
  }
}

function findInvoicePaidGuid(
  receipt: { logs: { address: string; topics: string[]; data: string }[] },
  invoiceId: string,
  router: string,
  seller: string,
): Hex | null {
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== router.toLowerCase()) continue;
    if (log.topics.length < 4) continue;
    if ((log.topics[0] ?? "").toLowerCase() !== INVOICE_PAID_TOPIC.toLowerCase()) continue;
    if ((log.topics[1] ?? "").toLowerCase() !== invoiceId.toLowerCase()) continue;
    const [emittedSeller, amount6, guid] = decodeAbiParameters(
      [{ type: "string" }, { type: "uint64" }, { type: "bytes32" }],
      log.data as Hex,
    );
    if (String(emittedSeller) !== seller) continue;
    if (BigInt(amount6) !== PRICE6) continue;
    return guid as Hex;
  }
  return null;
}

async function simulateDuplicatePay(
  publicClient: PublicClient,
  router: Hex,
  invoiceId: Hex,
  seller: string,
  account: Hex,
): Promise<{ errorName: string | null; message: string }> {
  try {
    await publicClient.simulateContract({
      address: router,
      abi: PAY_ABI,
      functionName: "pay",
      args: [invoiceId, seller, PRICE6],
      account,
    });
    return { errorName: null, message: "pay() simulation did not revert" };
  } catch (error) {
    let errorName: string | null = null;
    try {
      // Call walk as a method (it needs `this`). viem returns the matching error node;
      // the decoded custom error name is on node.data.errorName.
      const node = (error as { walk?: (fn: (node: unknown) => unknown) => unknown }).walk?.(
        (candidate) => (candidate as { data?: { errorName?: string } })?.data?.errorName,
      );
      errorName = (node as { data?: { errorName?: string } } | undefined)?.data?.errorName ?? null;
    } catch {
      errorName = null;
    }
    return { errorName, message: errorText(error).split("\n")[0] ?? "" };
  }
}

async function main(): Promise<void> {
  loadEnv();
  const args = process.argv.slice(2);
  const base = (
    argValue("--url") ??
    process.env.E2E_BASE_URL ??
    "http://localhost:3000"
  ).replace(/\/+$/, "");
  const label = argValue("--label") ?? "e2e";
  assert(/^https?:\/\//.test(base), `--url must start with http:// or https:// (got ${base}).`);
  const target = `${base}/api/premium/asset-report`;

  const deployment = loadDeployment();
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const seller = stellar.seller;
  const usdcIssuer = stellar.usdcIssuer || USDC_ISSUER_FALLBACK;
  const rpcUrl = process.env.ARBITRUM_RPC_URL || DEFAULT_ARBITRUM_RPC_URL;

  const rawKey = requireEnv("DEMO_AGENT_PRIVATE_KEY");
  assert(/^0x[0-9a-fA-F]{64}$/.test(rawKey), "DEMO_AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte testnet key.");
  const agentKey = rawKey as Hex;
  const agent = privateKeyToAccount(agentKey);
  const router = arb.router as Hex;

  console.log(`Passport 402 e2e (${label})`);
  console.log(`  Seller: ${base}`);
  console.log(`  Agent:  ${agent.address}`);
  console.log("");

  // Preflight: seller health and current balances.
  const healthResponse = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(30_000) });
  const health = (await healthResponse.json()) as { ok?: boolean; errors?: string[] };
  if (healthResponse.status !== 200 || health.ok !== true) {
    throw new Error(
      `Seller health is not ok (HTTP ${healthResponse.status}): ${(health.errors ?? []).join(" | ") || "ok=false"}`,
    );
  }
  console.log("  [1/6] Seller health ok");

  const publicClient = createEvmPublicClient(rpcUrl);
  const chainId = await publicClient.getChainId();
  assert(chainId === arb.chainId, `Arbitrum RPC chain id is ${chainId}, expected ${arb.chainId}.`);

  const reader = createStellarReaderFromDeployment(deployment, seller);
  const [ethFloatBefore, sellerBefore, vaultBefore] = await Promise.all([
    readEthFloat(router, rpcUrl),
    getSellerUsdc7(seller, usdcIssuer),
    reader.vaultBalance(),
  ]);
  assert(ethFloatBefore > 0n, "Router ETH float is zero.");
  assert(vaultBefore >= PRICE7, `Settlement vault has ${trim(vaultBefore, 7, 2)} USDC, needs 0.25 USDC.`);

  const ctx: RunContext = {};

  // Step 1: free call returns 402 with a valid challenge.
  const firstResponse = await fetch(target, { signal: AbortSignal.timeout(25_000) });
  assert(firstResponse.status === 402, `Free call returned HTTP ${firstResponse.status}, expected 402.`);
  const firstHeader = firstResponse.headers.get(PAYMENT_REQUIRED_HEADER);
  assert(firstHeader, "402 response is missing the PAYMENT-REQUIRED header.");
  const firstChallenge = decodePaymentRequired(firstHeader);
  const firstAccept = firstChallenge.accepts.find((item) => item.scheme === "passport");
  assert(firstAccept, "Challenge has no passport payment option.");
  assert(firstAccept.network === `eip155:${arb.chainId}`, `Challenge network is ${firstAccept.network}.`);
  assert(BigInt(firstAccept.amount) === PRICE6, `Challenge amount is ${firstAccept.amount}, expected ${PRICE6.toString()}.`);
  assert(firstAccept.asset.toLowerCase() === arb.usdc.toLowerCase(), "Challenge asset is not Arbitrum Sepolia USDC.");
  assert(firstAccept.payTo.toLowerCase() === arb.router.toLowerCase(), "Challenge payTo is not PassportRouter.");
  assert(firstAccept.extra.stellarSeller === seller, "Challenge stellarSeller is not the deployment seller.");
  assert(
    /^0x[0-9a-fA-F]{64}$/.test(firstAccept.extra.invoiceId) && !/^0x0+$/.test(firstAccept.extra.invoiceId),
    "Challenge extra.invoiceId is not a non-zero 32-byte hex id.",
  );
  console.log(`  [2/6] Free call 402 challenge ok (${trim(BigInt(firstAccept.amount), 6, 2)} USDC, invoice ${firstAccept.extra.invoiceId.slice(0, 10)}...)`);

  // Step 2: paid call through passportFetch (402 -> pay -> LayerZero -> Stellar -> 200).
  const progressAt: Record<string, number> = {};
  let pendingPolls = 0;
  const result = await passportFetch(target, {
    privateKey: agentKey,
    timeoutSeconds: 180,
    rpcUrl,
    onProgress: (event) => {
      progressAt[event] ??= Date.now();
      if (event === "pending") pendingPolls += 1;
    },
  });
  assert(result.status === 200, `Paid call returned HTTP ${result.status}: ${result.text.slice(0, 300)}`);
  assert(result.invoiceId, "Paid call did not return an invoice id.");
  assert(result.baseTx, "Paid call did not return a base transaction hash.");
  const invoiceId = result.invoiceId.toLowerCase() as Hex;
  const baseTx = result.baseTx.toLowerCase() as Hex;
  const arblast = `https://sepolia.arbiscan.io/tx/${baseTx}`;
  const lzLink = `https://testnet.layerzeroscan.com/tx/${baseTx}`;
  ctx.arbLink = arblast;
  ctx.lzLink = lzLink;

  const tChallenged = progressAt.challenged ?? Date.now();
  const tPaid = progressAt.paid ?? Date.now();
  const tServed = progressAt.served ?? Date.now();
  const challengeToPaidS = seconds(tPaid, tChallenged);
  const totalS = seconds(tServed, tChallenged);

  const body = result.body as Record<string, unknown> | null;
  assert(body && typeof body === "object", "200 body is not a JSON object.");
  assert(body.network === "testnet", `Live report network is ${String(body.network)}, expected testnet.`);
  assert(body.source === "horizon-testnet.stellar.org", `Live report source is ${String(body.source)}.`);
  assert(typeof body.fetchedAt === "string" && body.fetchedAt.length > 0, "Live report has no fetchedAt.");
  console.log(`  [3/6] Paid call 200 ok (invoice ${invoiceId.slice(0, 10)}..., pending polls ${pendingPolls})`);

  // Receipt JSON + links.
  const receiptResponse = await fetch(`${base}/api/passport/receipt/${invoiceId}`, {
    signal: AbortSignal.timeout(30_000),
  });
  assert(receiptResponse.status === 200, `Receipt request returned HTTP ${receiptResponse.status}.`);
  const receipt = (await receiptResponse.json()) as Receipt;
  assert(receipt.status === "served", `Receipt status is ${String(receipt.status)}, expected served.`);
  assert((receipt.baseTx ?? "").toLowerCase() === baseTx, "Receipt baseTx does not match the pay() transaction.");
  const stellarTx = (receipt.stellarTx ?? result.stellarTx ?? "").toLowerCase();
  assert(/^[0-9a-f]{64}$/.test(stellarTx), "Receipt has no Stellar settlement transaction hash.");
  assert(receipt.links?.base?.includes(baseTx), "Receipt link.base is missing or wrong.");
  assert(receipt.links?.lzScan?.includes(baseTx), "Receipt link.lzScan is missing or wrong.");
  assert(receipt.links?.stellar?.includes(stellarTx), "Receipt link.stellar is missing or wrong.");
  ctx.stellarLink = `https://stellar.expert/explorer/testnet/tx/${stellarTx}`;

  // Arbitrum receipt: gas fee and the InvoicePaid event GUID.
  const arbReceipt = await publicClient.getTransactionReceipt({ hash: baseTx });
  assert(arbReceipt.status === "success", `Arbitrum pay() transaction reverted (status ${arbReceipt.status}).`);
  const effectiveGasPrice = arbReceipt.effectiveGasPrice ?? (arbReceipt as unknown as { gasPrice?: bigint }).gasPrice ?? 0n;
  const arbGasFeeWei = arbReceipt.gasUsed * effectiveGasPrice;
  const decodedGuid = findInvoicePaidGuid(
    { logs: arbReceipt.logs.map((log) => ({ address: log.address, topics: [...log.topics], data: log.data })) },
    invoiceId,
    arb.router,
    seller,
  );
  const scan = await getLzScanMessage(baseTx);
  const guid = (decodedGuid ?? result.lzGuid ?? scan?.guid ?? "") as string;
  assert(/^0x[0-9a-fA-F]{64}$/.test(guid), "Could not read the LayerZero GUID for this payment.");
  if (result.lzGuid) assert(result.lzGuid.toLowerCase() === guid.toLowerCase(), "Receipt lzGuid does not match the InvoicePaid event.");

  // Router float delta = LayerZero fee paid from the operator float.
  const ethFloatAfter = await readEthFloat(router, rpcUrl);
  const lzFeeWei = ethFloatBefore - ethFloatAfter;
  assert(lzFeeWei > 0n, `Router ETH float did not decrease (${trim(ethFloatBefore, 18, 9)} -> ${trim(ethFloatAfter, 18, 9)} ETH); expected the LayerZero fee.`);

  // Stellar settlement tx and seller balance.
  const stellarInfo = await getHorizonTransaction(stellarTx);
  assert(stellarInfo.successful === true, `Stellar settlement transaction ${stellarTx} failed.`);
  const stellarFeeStroops = BigInt(stellarInfo.fee_charged);
  const paidToSettledS = Math.max(0, Math.round((Date.parse(stellarInfo.created_at) - tPaid) / 1000));
  const sellerAfter = await getSellerUsdc7(seller, usdcIssuer);
  const sellerDelta = sellerAfter - sellerBefore;
  assert(sellerDelta >= PRICE7, `Seller USDC increased by ${trim(sellerDelta, 7, 2)}, expected at least 0.25 USDC.`);
  const vaultAfter = await reader.vaultBalance();
  console.log(
    `  [4/6] Settled on Stellar (ledger ${stellarInfo.ledger}, seller +${trim(sellerDelta, 7, 2)} USDC, vault ${trim(vaultBefore, 7, 2)} -> ${trim(vaultAfter, 7, 2)} USDC)`,
  );

  // Step 3: duplicate invoice rejection on Arbitrum.
  const duplicate = await simulateDuplicatePay(publicClient, router, invoiceId, seller, agent.address);
  const duplicateRejected = duplicate.errorName === "InvoiceUsed" || duplicate.message.includes("InvoiceUsed");
  assert(
    duplicateRejected,
    `Duplicate pay() was not rejected with InvoiceUsed (errorName=${String(duplicate.errorName)}, message=${duplicate.message}).`,
  );
  const used = await readInvoiceUsed(router, invoiceId, rpcUrl);
  assert(used === true, `Router used(${invoiceId}) is ${String(used)}, expected true.`);
  console.log(`  [5/6] Duplicate invoice rejected: pay() simulation reverts with ${duplicate.errorName ?? "InvoiceUsed"}; used(invoice)=true`);

  // Step 4: idempotent paid retry returns the same body.
  const proofSignature = encodeProof(createProof({ invoiceId, txHash: baseTx }));
  const retryResponse = await fetch(target, {
    headers: { [PAYMENT_SIGNATURE_HEADER]: proofSignature },
    signal: AbortSignal.timeout(30_000),
  });
  assert(retryResponse.status === 200, `Paid retry returned HTTP ${retryResponse.status}, expected 200.`);
  const retryText = await retryResponse.text();
  assert(retryText === result.text, "Paid retry returned a different body than the first 200 response.");

  // Step 5: wrong proof rejection.
  const unknownId = `0x${randomBytes(32).toString("hex")}` as Hex;
  const unknownResponse = await fetch(target, {
    headers: { [PAYMENT_SIGNATURE_HEADER]: encodeProof(createProof({ invoiceId: unknownId })) },
    signal: AbortSignal.timeout(30_000),
  });
  assert(unknownResponse.status === 402, `Unknown invoice proof returned HTTP ${unknownResponse.status}, expected 402.`);
  const unknownHeader = unknownResponse.headers.get(PAYMENT_REQUIRED_HEADER);
  assert(unknownHeader, "Wrong-proof 402 response is missing the PAYMENT-REQUIRED header.");
  const unknownChallenge = decodePaymentRequired(unknownHeader);
  const unknownAccept = unknownChallenge.accepts.find((item) => item.scheme === "passport");
  assert(unknownAccept, "Wrong-proof 402 challenge has no passport payment option.");
  assert(
    unknownAccept.extra.invoiceId.toLowerCase() !== unknownId && unknownAccept.extra.invoiceId.toLowerCase() !== invoiceId,
    "Wrong-proof 402 challenge reused the unknown or paid invoice id.",
  );
  await unknownResponse.text();

  const unpaidChallengeResponse = await fetch(target, { signal: AbortSignal.timeout(25_000) });
  assert(unpaidChallengeResponse.status === 402, `Unpaid challenge call returned HTTP ${unpaidChallengeResponse.status}, expected 402.`);
  const unpaidHeader = unpaidChallengeResponse.headers.get(PAYMENT_REQUIRED_HEADER);
  assert(unpaidHeader, "Unpaid challenge 402 response is missing the PAYMENT-REQUIRED header.");
  const unpaidChallenge = decodePaymentRequired(unpaidHeader);
  const unpaidAccept = unpaidChallenge.accepts.find((item) => item.scheme === "passport");
  assert(unpaidAccept, "Unpaid challenge has no passport payment option.");
  const unpaidId = unpaidAccept.extra.invoiceId.toLowerCase();
  assert(unpaidId !== invoiceId, "Unpaid challenge reused the paid invoice id.");

  const unpaidResponse = await fetch(target, {
    headers: { [PAYMENT_SIGNATURE_HEADER]: encodeProof(createProof({ invoiceId: unpaidId })) },
    signal: AbortSignal.timeout(30_000),
  });
  assert(unpaidResponse.status === 202, `Unpaid invoice proof returned HTTP ${unpaidResponse.status}, expected 202.`);
  const retryAfter = unpaidResponse.headers.get("retry-after");
  assert(retryAfter !== null, "Unpaid 202 response has no Retry-After header.");
  const unpaidReceiptUrl = new URL(unpaidResponse.headers.get("location") ?? `/api/passport/receipt/${unpaidId}`, base);
  await unpaidResponse.text();
  const unpaidReceiptResponse = await fetch(unpaidReceiptUrl, { signal: AbortSignal.timeout(30_000) });
  assert(unpaidReceiptResponse.status === 200, `Unpaid receipt request returned HTTP ${unpaidReceiptResponse.status}.`);
  const unpaidReceipt = (await unpaidReceiptResponse.json()) as Receipt;
  assert(
    unpaidReceipt.status === "proof_received" && unpaidReceipt.payload === null,
    `Unpaid proof receipt is status=${String(unpaidReceipt.status)}, payload=${unpaidReceipt.payload === null ? "null" : "present"}; expected proof_received with no payload.`,
  );
  console.log(
    `  [6/6] Proof rejection ok: unknown invoice 402; unpaid invoice 202 (proof_received, no payload, Retry-After ${retryAfter} s); paid retry 200 same body`,
  );

  // Measured values and evidence.
  const arbGasEth = trim(arbGasFeeWei, 18, 9);
  const lzFeeEth = trim(lzFeeWei, 18, 9);
  const stellarXlm = trim(stellarFeeStroops, 7, 4);
  const date = new Date().toISOString().slice(0, 10);
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const shortBase = base.replace(/^https?:\/\//, "");
  const scanText = scan?.status ? scan.status : "not fetched yet";

  appendEvidence(
    `- ${date} - e2e (${label}) on ${base}: full flow HTTP 402 -> pay -> 202 -> 200. Invoice \`${invoiceId}\`. Arb tx ${arbLast(ctx)} . LayerZero scan ${ctx.lzLink} (GUID \`${guid}\`, scan status ${scanText}). Stellar tx ${ctx.stellarLink} (ledger ${stellarInfo.ledger}, fee ${stellarFeeStroops.toString()} stroops = ${stellarXlm} XLM, source ${stellarInfo.source_account}). Timings: challenge->paid ${challengeToPaidS} s, paid->settled ${paidToSettledS} s, challenge->200 ${totalS} s. Fees: Arb gas ${arbGasEth} ETH, LayerZero fee ${lzFeeEth} ETH (router float delta), Stellar ${stellarXlm} XLM. Seller +${trim(sellerDelta, 7, 2)} USDC; vault ${trim(vaultBefore, 7, 2)} -> ${trim(vaultAfter, 7, 2)} USDC. Duplicate pay() rejected with ${duplicate.errorName ?? "InvoiceUsed"} (simulation) and used(invoice)=true. Idempotent paid retry returned 200 with the same body. Wrong proof rejected: unknown invoice 402, unpaid invoice 202 (receipt proof_received, no payload).`,
  );
  appendCostRow(
    `| ${stamp} UTC | ${label} (${shortBase}) | ${arbGasEth} | ${lzFeeEth} | ${paidToSettledS} | ${stellarXlm} (${stellarFeeStroops.toString()} stroops) | ${totalS} | [Arb](${arbLast(ctx)}) [LZ](${ctx.lzLink}) [Stellar](${ctx.stellarLink}) |`,
  );

  console.log("");
  console.log(`E2E PASSED (${label})`);
  console.log(`  Invoice:     ${invoiceId}`);
  console.log(`  Arb tx:      ${arbLast(ctx)}`);
  console.log(`  LZ scan:     ${ctx.lzLink} (GUID ${guid}, status ${scanText})`);
  console.log(`  Stellar tx:  ${ctx.stellarLink} (ledger ${stellarInfo.ledger}, fee ${stellarFeeStroops.toString()} stroops = ${stellarXlm} XLM)`);
  console.log(`  Timings:     challenge->paid ${challengeToPaidS} s, paid->settled ${paidToSettledS} s, challenge->200 ${totalS} s`);
  console.log(`  Fees:        Arb gas ${arbGasEth} ETH, LayerZero fee ${lzFeeEth} ETH, Stellar ${stellarXlm} XLM`);
  console.log(`  Balances:    seller +${trim(sellerDelta, 7, 2)} USDC (${trim(sellerBefore, 7, 2)} -> ${trim(sellerAfter, 7, 2)}), vault ${trim(vaultBefore, 7, 2)} -> ${trim(vaultAfter, 7, 2)} USDC, router float ${trim(ethFloatBefore, 18, 6)} -> ${trim(ethFloatAfter, 18, 6)} ETH`);
  console.log("  Evidence appended to docs/evidence.md and docs/cost-latency.md");
}

function arbLast(ctx: RunContext): string {
  return ctx.arbLink ?? "";
}

main().catch((error: unknown) => {
  console.error(`E2E FAILED: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
  process.exit(1);
});
