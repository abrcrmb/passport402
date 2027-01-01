/**
 * Minimal day-2 gate payment: 0.25 USDC pay() on Arbitrum Sepolia that settles
 * to USDC at the seller on Stellar testnet.
 *
 * Flow:
 *   1. Preflight checks: peers, vault, router ETH float, agent funds, seller trustline.
 *   2. Demo agent approves USDC to PassportRouter (exact amount, only if needed).
 *   3. Demo agent calls PassportRouter.pay(invoiceId, stellarSeller, 250000).
 *   4. Poll PassportSettlement.is_paid(invoiceId) for up to 120 s.
 *   5. Verify the seller USDC balance increased by 2.5000000 USDC (0.25 USDC at 7 dp)
 *      and that the router marked the invoice used.
 *   6. Append the real proof to docs/evidence.md.
 *
 * Needs DEMO_AGENT_PRIVATE_KEY and STELLAR_DEPLOY_SECRET (testnet only).
 * The Stellar seller defaults to deployments.stellar.seller, then to the Stellar owner.
 * Testnet only. Never prints a secret.
 */
import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStellarInvocation } from "./lib/stellar-cli.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentsPath = resolve(root, "deployments/testnet.json");
const evidencePath = resolve(root, "docs/evidence.md");

type Deployments = {
  arbitrumSepolia: {
    chainId: number;
    eid: number;
    usdc: string;
    router: string;
  };
  stellar: {
    rpcUrl: string;
    networkPassphrase: string;
    eid: number;
    usdcSac: string;
    usdcIssuer?: string;
    settlement: string;
    settlementPeerBytes32: string;
    evmRouterPeerBytes32: string;
    seller: string;
  };
};

type HorizonAccount = {
  balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[];
};

type SendReceipt = {
  status?: string;
  transactionHash?: string;
  gasUsed?: string;
  effectiveGasPrice?: string;
};

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const USDC_ISSUER_FALLBACK = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const PRICE6 = 250_000n; // 0.25 USDC (6 dp)
const PRICE7 = 2_500_000n; // 0.25 USDC (7 dp)
const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 120_000;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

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
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Put it in .env (testnet only).`);
  return value;
}

function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase()) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error("Invalid base32 character in StrKey.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** Derive the G... account address from an S... secret seed. */
function accountFromSecret(secret: string): string {
  const raw = base32Decode(secret.trim());
  if (raw.length !== 35 || raw[0] !== 0x90) {
    throw new Error("Stellar secret is not a valid S... secret key.");
  }
  const seed = raw.subarray(1, 33);
  const der = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    seed,
  ]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const publicDer = createPublicKey(privateKey).export({ format: "der", type: "spki" }) as Buffer;
  const publicKey = publicDer.subarray(publicDer.length - 32);
  const body = Buffer.concat([Buffer.from([0x30]), publicKey]);
  const crc = crc16Xmodem(body);
  return base32Encode(Buffer.concat([body, Buffer.from([crc & 0xff, (crc >> 8) & 0xff])]));
}

function firstUint(output: string): bigint {
  const token = output.trim().split(/\s+/)[0] ?? "";
  if (!/^\d+$/.test(token)) {
    throw new Error(`Expected a number, got: ${output.trim().slice(0, 200)}`);
  }
  return BigInt(token);
}

function lastLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) throw new Error("Command returned no output.");
  return lines[lines.length - 1] ?? "";
}

function parseI128(output: string): bigint {
  const raw = lastLine(output).replace(/["']/g, "").trim();
  if (!/^-?\d+$/.test(raw)) throw new Error(`Expected an integer, got: ${raw.slice(0, 120)}`);
  return BigInt(raw);
}

function normalizeHex(value: string): string {
  return value.toLowerCase().replaceAll("0x", "");
}

function formatUnits(value: bigint, decimals: number, places = 6): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const frac = value % base;
  const fracStr = frac
    .toString()
    .padStart(decimals, "0")
    .slice(0, places)
    .replace(/0+$/, "");
  return fracStr ? `${whole}.${fracStr}` : `${whole}`;
}

function castCall(rpcUrl: string, to: string, sig: string, args: string[] = []): string {
  return execFileSync("cast", ["call", to, sig, ...args, "--rpc-url", rpcUrl], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function castBalanceWei(rpcUrl: string, address: string): bigint {
  const output = execFileSync("cast", ["balance", address, "--rpc-url", rpcUrl], {
    encoding: "utf8",
  }).trim();
  return firstUint(output);
}

function castSend(
  rpcUrl: string,
  privateKey: string,
  to: string,
  sig: string,
  args: string[],
): SendReceipt {
  const output = execFileSync(
    "cast",
    ["send", to, sig, ...args, "--rpc-url", rpcUrl, "--private-key", privateKey, "--json"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const receipt = JSON.parse(output) as SendReceipt;
  if (receipt.status !== "0x1" && receipt.status !== "1") {
    throw new Error(`Transaction failed (status ${String(receipt.status)}).`);
  }
  if (!receipt.transactionHash) throw new Error("cast send output has no transactionHash.");
  return receipt;
}

function stellarInvoke(p: {
  id: string;
  source: string;
  rpcUrl: string;
  passphrase: string;
  send: boolean;
  fn: string;
  args: string[];
}): string {
  const invocation = buildStellarInvocation({
    args: [
      "contract",
      "invoke",
      "--id",
      p.id,
      "--rpc-url",
      p.rpcUrl,
      "--network-passphrase",
      p.passphrase,
      p.send ? "--send=yes" : "--send=no",
      "--",
      p.fn,
      ...p.args,
    ],
    sourceAccount: p.source,
    signWithKey: p.send ? process.env.STELLAR_OWNER2_SECRET : undefined,
  });
  const output = execFileSync("stellar", invocation.args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: invocation.env,
  });
  return output.trim();
}

async function getAccount(address: string): Promise<HorizonAccount | null> {
  const response = await fetch(`${HORIZON_URL}/accounts/${address}`);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Horizon account request failed (HTTP ${response.status}).`);
  }
  return (await response.json()) as HorizonAccount;
}

function appendEvidence(line: string): void {
  const current = existsSync(evidencePath) ? readFileSync(evidencePath, "utf8") : "";
  const prefix = current.length === 0 ? "" : current.endsWith("\n") ? "" : "\n";
  writeFileSync(evidencePath, `${current}${prefix}${line}\n`);
}

function redactSecrets(text: string): string {
  let out = text;
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "STELLAR_DEPLOY_SECRET",
    "DEMO_AGENT_PRIVATE_KEY",
    "OPERATOR_STELLAR_SECRET",
    "STELLAR_OWNER2_SECRET",
    "OWNER2_PRIVATE_KEY",
  ]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function main(): Promise<void> {
  loadEnv();

  const deployments = JSON.parse(readFileSync(deploymentsPath, "utf8")) as Deployments;
  const arb = deployments.arbitrumSepolia;
  const stellar = deployments.stellar;

  const agentPrivateKey = requireEnv("DEMO_AGENT_PRIVATE_KEY");
  if (!/^0x[0-9a-fA-F]{64}$/.test(agentPrivateKey)) {
    throw new Error("DEMO_AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte testnet key.");
  }
  const stellarSecret = process.env.STELLAR_DEPLOY_SECRET;
  const arbRpcUrl = process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
  const stellarRpcUrl = process.env.STELLAR_RPC_URL || stellar.rpcUrl || "https://soroban-testnet.stellar.org";
  const passphrase = stellar.networkPassphrase || "Test SDF Network ; September 2015";
  const usdcIssuer = stellar.usdcIssuer || USDC_ISSUER_FALLBACK;

  if (!arb.router) throw new Error("arbitrumSepolia.router is empty. Run npm run deploy:evm first.");
  if (!stellar.settlement) {
    throw new Error("stellar.settlement is empty. Run npm run deploy:stellar first.");
  }
  if (!stellar.settlementPeerBytes32 || !stellar.evmRouterPeerBytes32) {
    throw new Error("Peers are not set in deployments/testnet.json. Run npm run set-peers first.");
  }

  const agent = execFileSync("cast", ["wallet", "address", "--private-key", agentPrivateKey], {
    encoding: "utf8",
  }).trim();

  let seller = stellar.seller;
  if (!seller) {
    if (!stellarSecret) {
      throw new Error(
        "stellar.seller is empty and STELLAR_DEPLOY_SECRET is not set, so the seller address is unknown. Run npm run fund first or set deployments.stellar.seller.",
      );
    }
    seller = accountFromSecret(stellarSecret);
    stellar.seller = seller;
    writeFileSync(deploymentsPath, `${JSON.stringify(deployments, null, 2)}\n`);
    console.log("stellar.seller was empty; using the Stellar owner as the temporary seller.");
  }
  if (!/^G[A-Z2-7]{55}$/.test(seller)) {
    throw new Error(`stellar.seller is not a G... account address: ${seller}`);
  }

  console.log("Preflight checks...");

  // Peers on both sides.
  const routerPeer = castCall(arbRpcUrl, arb.router, "stellarPeer()(bytes32)");
  if (!/^0x[0-9a-fA-F]{64}$/.test(routerPeer) || /^0x0+$/.test(routerPeer)) {
    throw new Error("PassportRouter stellarPeer is zero. Run npm run set-peers first.");
  }
  if (normalizeHex(routerPeer) !== normalizeHex(stellar.settlementPeerBytes32)) {
    throw new Error(
      `PassportRouter stellarPeer ${routerPeer} does not match stellar.settlementPeerBytes32 ${stellar.settlementPeerBytes32}.`,
    );
  }
  const stellarPeerView = stellarInvoke({
    id: stellar.settlement,
    source: seller,
    rpcUrl: stellarRpcUrl,
    passphrase,
    send: false,
    fn: "peer",
    args: ["--eid", String(arb.eid)],
  });
  const expectedRouterPeer = `0x${"0".repeat(24)}${arb.router.slice(2).toLowerCase()}`;
  if (!normalizeHex(stellarPeerView).includes(normalizeHex(expectedRouterPeer))) {
    throw new Error(
      `PassportSettlement peer for EID ${arb.eid} does not match the router ${arb.router}. Run npm run set-peers first.`,
    );
  }
  console.log(`  Peers OK: router ${arb.router} <-> settlement ${stellar.settlement}`);

  // Seller account and trustline.
  const sellerAccount = await getAccount(seller);
  if (!sellerAccount) {
    throw new Error(`Seller ${seller} is not active on Stellar testnet. Run npm run fund first.`);
  }
  const sellerTrustline = sellerAccount.balances.some(
    (b) =>
      b.asset_type === "credit_alphanum4" &&
      b.asset_code === "USDC" &&
      b.asset_issuer === usdcIssuer,
  );
  if (!sellerTrustline) {
    throw new Error(`Seller ${seller} has no test USDC trustline. Run npm run fund first.`);
  }

  const readSellerUsdc = (): bigint =>
    parseI128(
      stellarInvoke({
        id: stellar.usdcSac,
        source: seller,
        rpcUrl: stellarRpcUrl,
        passphrase,
        send: false,
        fn: "balance",
        args: ["--id", seller],
      }),
    );
  const readVault = (): bigint =>
    parseI128(
      stellarInvoke({
        id: stellar.settlement,
        source: seller,
        rpcUrl: stellarRpcUrl,
        passphrase,
        send: false,
        fn: "vault_balance",
        args: [],
      }),
    );

  const sellerUsdcBefore = readSellerUsdc();
  const vault = readVault();
  if (vault < PRICE7) {
    throw new Error(
      `Vault has ${formatUnits(vault, 7)} USDC and needs at least ${formatUnits(PRICE7, 7)} USDC. Run npm run fund first.`,
    );
  }

  // Agent funds.
  const agentUsdc = firstUint(
    castCall(arbRpcUrl, arb.usdc, "balanceOf(address)(uint256)", [agent]),
  );
  const agentEth = castBalanceWei(arbRpcUrl, agent);
  if (agentUsdc < PRICE6) {
    throw new Error(
      `Demo agent ${agent} has ${formatUnits(agentUsdc, 6)} USDC on Arbitrum Sepolia and needs ${formatUnits(PRICE6, 6)} USDC. Get test USDC at https://faucet.circle.com (choose Arbitrum Sepolia).`,
    );
  }
  if (agentEth === 0n) {
    throw new Error(
      `Demo agent ${agent} has no Arbitrum Sepolia ETH for gas. Get test ETH from a faucet, for example https://www.alchemy.com/faucets/arbitrum-sepolia , https://faucet.quicknode.com/arbitrum/sepolia or https://faucets.chain.link/arbitrum-sepolia .`,
    );
  }
  console.log(`  Agent ${agent}: ${formatUnits(agentUsdc, 6)} USDC, ${formatUnits(agentEth, 18)} ETH`);

  // New random invoice (32 bytes, never zero).
  let invoiceId = "";
  do {
    invoiceId = `0x${randomBytes(32).toString("hex")}`;
  } while (/^0x0+$/.test(invoiceId));
  const invoiceHex = invoiceId.slice(2);

  // Router ETH float must cover the LayerZero fee.
  const fee = firstUint(
    castCall(arbRpcUrl, arb.router, "quotePay(bytes32,string,uint64)(uint256)", [
      invoiceId,
      seller,
      PRICE6.toString(),
      "--from",
      agent,
    ]),
  );
  const ethFloat = firstUint(castCall(arbRpcUrl, arb.router, "ethFloat()(uint256)"));
  if (ethFloat < fee) {
    throw new Error(
      `Router ETH float is ${formatUnits(ethFloat, 18)} ETH and the LayerZero fee is ${formatUnits(fee, 18)} ETH. Run npm run fund first.`,
    );
  }
  console.log(`  Invoice: ${invoiceId}`);
  console.log(`  Quote:   ${formatUnits(fee, 18)} ETH LayerZero fee (float ${formatUnits(ethFloat, 18)} ETH)`);

  // Approve the router if the allowance is too low.
  const allowance = firstUint(
    castCall(arbRpcUrl, arb.usdc, "allowance(address,address)(uint256)", [agent, arb.router]),
  );
  if (allowance < PRICE6) {
    console.log(`Approving ${formatUnits(PRICE6, 6)} USDC for PassportRouter...`);
    castSend(arbRpcUrl, agentPrivateKey, arb.usdc, "approve(address,uint256)", [
      arb.router,
      PRICE6.toString(),
    ]);
  }

  // Send the payment.
  console.log(`Paying ${formatUnits(PRICE6, 6)} USDC on Arbitrum Sepolia...`);
  const sentAt = Date.now();
  const receipt = castSend(arbRpcUrl, agentPrivateKey, arb.router, "pay(bytes32,string,uint64)", [
    invoiceId,
    seller,
    PRICE6.toString(),
  ]);
  const txHash = receipt.transactionHash as string;
  const arbLink = `https://sepolia.arbiscan.io/tx/${txHash}`;
  const lzLink = `https://testnet.layerzeroscan.com/tx/${txHash}`;
  console.log(`  Arb tx:  ${arbLink}`);
  console.log(`  LZ scan: ${lzLink}`);

  // Poll Stellar until the settlement records the invoice as paid.
  console.log("Waiting for LayerZero delivery and Stellar settlement (up to 120 s)...");
  let paid = false;
  let lastError = "";
  while (Date.now() - sentAt < POLL_TIMEOUT_MS) {
    try {
      const output = stellarInvoke({
        id: stellar.settlement,
        source: seller,
        rpcUrl: stellarRpcUrl,
        passphrase,
        send: false,
        fn: "is_paid",
        args: ["--invoice_id", JSON.stringify(invoiceHex)],
      });
      paid = lastLine(output).replace(/["']/g, "").trim() === "true";
      lastError = "";
      if (paid) break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(POLL_INTERVAL_MS);
  }
  if (!paid) {
    const detail = lastError ? ` Last error: ${lastError}` : "";
    throw new Error(
      `Invoice ${invoiceId} is not paid on Stellar after 120 s. Arb tx: ${arbLink} . LayerZero scan: ${lzLink} . The message may still be delivered; run npm run gate:pay again with a new invoice only after you check is_paid.${detail}`,
    );
  }
  const latencySeconds = Math.round((Date.now() - sentAt) / 1000);
  console.log(`  is_paid(${invoiceId}) = true after ${latencySeconds} s`);

  // Verify the router marked the invoice used and the Stellar record matches.
  const used = castCall(arbRpcUrl, arb.router, "used(bytes32)(bool)", [invoiceId]).trim();
  if (used !== "true") {
    throw new Error(`Arbitrum router used(${invoiceId}) is ${used}, expected true.`);
  }

  const paymentRaw = stellarInvoke({
    id: stellar.settlement,
    source: seller,
    rpcUrl: stellarRpcUrl,
    passphrase,
    send: false,
    fn: "get_payment",
    args: ["--invoice_id", JSON.stringify(invoiceHex)],
  });
  const paymentText = paymentRaw.replace(/\s+/g, " ");
  if (!paymentText.includes(seller)) {
    throw new Error(`get_payment output does not include the seller ${seller}: ${paymentText.slice(0, 400)}`);
  }
  if (!paymentText.includes(PRICE7.toString())) {
    throw new Error(
      `get_payment output does not include amount7 ${PRICE7.toString()}: ${paymentText.slice(0, 400)}`,
    );
  }

  const sellerUsdcAfter = readSellerUsdc();
  const delta = sellerUsdcAfter - sellerUsdcBefore;
  if (delta < PRICE7) {
    throw new Error(
      `Seller USDC balance increased by ${formatUnits(delta, 7)} USDC, expected at least ${formatUnits(PRICE7, 7)} USDC.`,
    );
  }

  const gasFeeWei =
    receipt.gasUsed && receipt.effectiveGasPrice
      ? BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)
      : null;
  const gasText = gasFeeWei !== null ? `, Arb gas fee ${formatUnits(gasFeeWei, 18, 8)} ETH` : "";

  const date = new Date().toISOString().slice(0, 10);
  appendEvidence(
    `- ${date} - day-2 gate: 0.25 USDC pay() on Arbitrum Sepolia settled to USDC at the seller on Stellar testnet. Invoice \`${invoiceId}\`. Router \`${arb.router}\`. Settlement \`${stellar.settlement}\`. Seller \`${seller}\`. Arb tx ${arbLink} . LayerZero scan ${lzLink} . Seller +${formatUnits(delta, 7)} USDC, is_paid true, latency ${latencySeconds} s${gasText}.`,
  );

  console.log("");
  console.log("Day-2 gate PASSED");
  console.log(`  Invoice:   ${invoiceId}`);
  console.log(`  Arb tx:    ${arbLink}`);
  console.log(`  LZ scan:   ${lzLink}`);
  console.log(`  Settlement: ${stellar.settlement}`);
  console.log(`  Seller:    ${seller}`);
  console.log(`  Seller USDC: ${formatUnits(sellerUsdcBefore, 7)} -> ${formatUnits(sellerUsdcAfter, 7)} (+${formatUnits(delta, 7)} USDC)`);
  console.log(`  Vault USDC: ${formatUnits(readVault(), 7)} (was ${formatUnits(vault, 7)})`);
  console.log(`  Latency:   ${latencySeconds} s${gasText}`);
  console.log("  Evidence appended to docs/evidence.md");
}

main().catch((error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
