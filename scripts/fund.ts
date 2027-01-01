/**
 * Fund the day-2 gate.
 *
 * 1. Arbitrum Sepolia: top up the PassportRouter ETH float to the float target
 *    (default 0.01 ETH, minimum 0.005 ETH) from the deployer wallet.
 * 2. Stellar testnet: make sure the seller (default: the Stellar owner) has a
 *    USDC trustline.
 * 3. Stellar testnet: if the owner is short on USDC, swap test XLM to test USDC
 *    on the Stellar DEX, then move USDC into the settlement vault up to the
 *    vault target (default 10 USDC, minimum 5 USDC).
 * 4. Report the demo agent balances.
 *
 * Targets: npm run fund -- [--float <ETH>] [--vault <USDC>]
 *
 * Needs DEPLOYER_PRIVATE_KEY, STELLAR_DEPLOY_SECRET and DEMO_AGENT_PRIVATE_KEY
 * (testnet only). Testnet only. Never prints a secret.
 */
import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildStellarInvocation } from "./lib/stellar-cli.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentsPath = resolve(root, "deployments/testnet.json");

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

type HorizonBalance = {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
};

type HorizonAccount = { balances: HorizonBalance[] };

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const USDC_ISSUER_FALLBACK = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const DEFAULT_ETH_FLOAT_TARGET_WEI = 10_000_000_000_000_000n; // 0.01 ETH
const ETH_FLOAT_MIN_WEI = 5_000_000_000_000_000n; // 0.005 ETH
const DEFAULT_VAULT_TARGET7 = 100_000_000n; // 10 USDC (7 dp)
const VAULT_MIN7 = 50_000_000n; // 5 USDC (7 dp)
const AGENT_USDC_WARN6 = 1_000_000n; // 1 USDC (6 dp)
const XLM_RESERVE_STROOPS = 50_000_000n; // keep 5 XLM for fees

const USAGE = `Usage: npm run fund -- [options]

Options:
  --float <ETH>    Router ETH float target (minimum 0.005, default 0.01)
  --vault <USDC>   Settlement vault target (minimum 5, default 10)
  -h, --help       Show this help

Examples:
  npm run fund
  npm run fund -- --float 0.02 --vault 25`;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export interface FundCliOptions {
  help: boolean;
  floatTargetWei: bigint;
  vaultTarget7: bigint;
}

export function parseTargetAmount(text: string, decimals: number, label: string): bigint {
  const trimmed = text.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`${label} must be a positive decimal number, for example 0.02.`);
  }
  const whole = match[1] ?? "0";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new Error(`${label} supports at most ${decimals} decimal places.`);
  }
  const fractionText = fraction.padEnd(decimals, "0");
  const fractionValue = fractionText ? BigInt(fractionText) : 0n;
  return BigInt(whole) * 10n ** BigInt(decimals) + fractionValue;
}

/** Exit code after funding: 1 when the router float ends below the requested target. */
export function routerFloatExitCode(ethFloatWei: bigint, floatTargetWei: bigint): number {
  return ethFloatWei < floatTargetWei ? 1 : 0;
}

export function parseFundArgs(argv: string[]): FundCliOptions {
  let floatTargetWei = DEFAULT_ETH_FLOAT_TARGET_WEI;
  let vaultTarget7 = DEFAULT_VAULT_TARGET7;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    let name = arg;
    let value: string | undefined;
    const equals = arg.indexOf("=");
    if (arg.startsWith("--") && equals > 2) {
      name = arg.slice(0, equals);
      value = arg.slice(equals + 1);
    }
    if (name === "--float" || name === "--float-target") {
      const raw = value ?? argv[++i];
      if (!raw) throw new Error(`${name} needs an ETH amount, for example 0.02.`);
      const parsed = parseTargetAmount(raw, 18, name);
      if (parsed < ETH_FLOAT_MIN_WEI) {
        throw new Error(
          `Router float target ${formatUnits(parsed, 18, 18)} ETH is below the ${formatUnits(ETH_FLOAT_MIN_WEI, 18, 18)} ETH minimum.`,
        );
      }
      floatTargetWei = parsed;
    } else if (name === "--vault" || name === "--vault-target") {
      const raw = value ?? argv[++i];
      if (!raw) throw new Error(`${name} needs a USDC amount, for example 15.`);
      const parsed = parseTargetAmount(raw, 7, name);
      if (parsed < VAULT_MIN7) {
        throw new Error(
          `Vault target ${formatUnits(parsed, 7, 7)} USDC is below the ${formatUnits(VAULT_MIN7, 7, 7)} USDC minimum.`,
        );
      }
      vaultTarget7 = parsed;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}. Run npm run fund -- --help.`);
    } else {
      throw new Error(`Unexpected argument: ${arg}. Run npm run fund -- --help.`);
    }
  }

  return { help, floatTargetWei, vaultTarget7 };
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

function parseDecimal7(text: string): bigint {
  const [whole = "0", frac = ""] = text.split(".");
  return BigInt(whole) * 10_000_000n + BigInt((frac + "0000000").slice(0, 7));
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
  args: string[],
): { status?: string; transactionHash?: string } {
  const output = execFileSync(
    "cast",
    ["send", ...args, "--rpc-url", rpcUrl, "--private-key", privateKey, "--json"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const receipt = JSON.parse(output) as { status?: string; transactionHash?: string };
  if (receipt.status !== "0x1" && receipt.status !== "1") {
    throw new Error(`Transaction failed (status ${String(receipt.status)}).`);
  }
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

async function ensureAccount(address: string): Promise<HorizonAccount> {
  const existing = await getAccount(address);
  if (existing) return existing;
  console.log(`Funding Stellar account ${address} with test XLM from Friendbot...`);
  const response = await fetch(`${FRIENDBOT_URL}?addr=${address}`);
  if (!response.ok) {
    throw new Error(
      `Friendbot failed for ${address} (HTTP ${response.status}). Open ${FRIENDBOT_URL}?addr=${address} in a browser.`,
    );
  }
  const account = await getAccount(address);
  if (!account) throw new Error(`Account ${address} is still not visible on Horizon.`);
  return account;
}

function hasTrustline(account: HorizonAccount, issuer: string): boolean {
  return account.balances.some(
    (b) =>
      b.asset_type === "credit_alphanum4" &&
      b.asset_code === "USDC" &&
      b.asset_issuer === issuer,
  );
}

async function ensureTrustline(p: {
  address: string;
  secret: string | null;
  issuer: string;
  rpcUrl: string;
  passphrase: string;
}): Promise<HorizonAccount> {
  let account = await getAccount(p.address);
  if (!account) throw new Error(`Stellar account ${p.address} does not exist.`);
  if (hasTrustline(account, p.issuer)) return account;
  if (!p.secret) {
    throw new Error(
      `Account ${p.address} needs a USDC trustline and no secret is configured to sign for it. Set deployments.stellar.seller to the Stellar owner, or add the trustline yourself.`,
    );
  }
  console.log(`Adding a USDC trustline to ${p.address}...`);
  const trustlineInvocation = buildStellarInvocation({
    args: [
      "tx",
      "new",
      "change-trust",
      "--line",
      `USDC:${p.issuer}`,
      "--rpc-url",
      p.rpcUrl,
      "--network-passphrase",
      p.passphrase,
    ],
    sourceAccount: p.secret,
    signWithKey: process.env.STELLAR_OWNER2_SECRET,
  });
  execFileSync("stellar", trustlineInvocation.args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: trustlineInvocation.env,
  });
  account = await getAccount(p.address);
  if (!account || !hasTrustline(account, p.issuer)) {
    throw new Error(`USDC trustline is still missing on ${p.address}.`);
  }
  return account;
}

function sacBalance7(p: {
  usdcSac: string;
  account: string;
  source: string;
  rpcUrl: string;
  passphrase: string;
}): bigint {
  const output = stellarInvoke({
    id: p.usdcSac,
    source: p.source,
    rpcUrl: p.rpcUrl,
    passphrase: p.passphrase,
    send: false,
    fn: "balance",
    args: ["--id", p.account],
  });
  return parseI128(output);
}

/** Sell test XLM for at least `needed7` USDC on the Stellar DEX. */
async function swapXlmToUsdc(p: {
  address: string;
  secret: string;
  issuer: string;
  needed7: bigint;
  rpcUrl: string;
  passphrase: string;
}): Promise<void> {
  const buffered7 = (p.needed7 * 11n + 9n) / 10n; // 10% price buffer
  const bookResponse = await fetch(
    `${HORIZON_URL}/order_book?selling_asset_type=native&buying_asset_type=credit_alphanum4&buying_asset_code=USDC&buying_asset_issuer=${p.issuer}&limit=200`,
  );
  if (!bookResponse.ok) {
    throw new Error(`Horizon order book request failed (HTTP ${bookResponse.status}).`);
  }
  const book = (await bookResponse.json()) as {
    asks?: { price_r: { n: number; d: number }; amount: string }[];
  };
  const asks = book.asks ?? [];
  let xlmStroops = 0n;
  let quoted7 = 0n;
  for (const ask of asks) {
    if (quoted7 >= buffered7) break;
    const amountStroops = parseDecimal7(ask.amount);
    const usdc7 = (amountStroops * BigInt(ask.price_r.n)) / BigInt(ask.price_r.d);
    quoted7 += usdc7;
    xlmStroops += amountStroops;
  }
  if (quoted7 < buffered7) {
    throw new Error("Not enough USDC offers on the Stellar testnet DEX to buy the vault amount.");
  }

  const account = await getAccount(p.address);
  if (!account) throw new Error(`Stellar account ${p.address} does not exist.`);
  const native = account.balances.find((b) => b.asset_type === "native");
  if (!native) throw new Error(`No XLM balance found for ${p.address}.`);
  const xlmBalance = parseDecimal7(native.balance);
  if (xlmBalance < xlmStroops + XLM_RESERVE_STROOPS) {
    throw new Error(
      `Stellar account ${p.address} has ${formatUnits(xlmBalance, 7)} XLM. It needs ${formatUnits(xlmStroops + XLM_RESERVE_STROOPS, 7)} XLM to buy USDC and keep a fee reserve. Fund it with Friendbot: ${FRIENDBOT_URL}?addr=${p.address}`,
    );
  }

  console.log(
    `Swapping ${formatUnits(xlmStroops, 7)} test XLM for USDC (minimum ${formatUnits(p.needed7, 7)} USDC)...`,
  );
  const swapInvocation = buildStellarInvocation({
    args: [
      "tx",
      "new",
      "path-payment-strict-send",
      "--send-asset",
      "native",
      "--send-amount",
      xlmStroops.toString(),
      "--destination",
      p.address,
      "--dest-asset",
      `USDC:${p.issuer}`,
      "--dest-min",
      p.needed7.toString(),
      "--rpc-url",
      p.rpcUrl,
      "--network-passphrase",
      p.passphrase,
    ],
    sourceAccount: p.secret,
    signWithKey: process.env.STELLAR_OWNER2_SECRET,
  });
  execFileSync("stellar", swapInvocation.args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: swapInvocation.env,
  });
}

async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseFundArgs(argv);
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const { floatTargetWei, vaultTarget7 } = options;

  loadEnv();

  const deployments = JSON.parse(readFileSync(deploymentsPath, "utf8")) as Deployments;
  const arb = deployments.arbitrumSepolia;
  const stellar = deployments.stellar;

  const evmPrivateKey = requireEnv("DEPLOYER_PRIVATE_KEY");
  const stellarSecret = requireEnv("STELLAR_DEPLOY_SECRET");
  const agentPrivateKey = requireEnv("DEMO_AGENT_PRIVATE_KEY");
  if (!/^0x[0-9a-fA-F]{64}$/.test(evmPrivateKey)) {
    throw new Error("DEPLOYER_PRIVATE_KEY must be a 0x-prefixed 32-byte testnet key.");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(agentPrivateKey)) {
    throw new Error("DEMO_AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte testnet key.");
  }

  const arbRpcUrl = process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
  const stellarRpcUrl = process.env.STELLAR_RPC_URL || stellar.rpcUrl || "https://soroban-testnet.stellar.org";
  const passphrase = stellar.networkPassphrase || "Test SDF Network ; September 2015";
  const usdcIssuer = stellar.usdcIssuer || USDC_ISSUER_FALLBACK;

  if (!arb.router) throw new Error("arbitrumSepolia.router is empty. Run npm run deploy:evm first.");
  if (!stellar.settlement) {
    throw new Error("stellar.settlement is empty. Run npm run deploy:stellar first.");
  }
  if (!stellar.settlementPeerBytes32 || !stellar.evmRouterPeerBytes32) {
    console.log("Warning: peer fields are empty in deployments/testnet.json. Run npm run set-peers.");
  }

  const deployer = execFileSync("cast", ["wallet", "address", "--private-key", evmPrivateKey], {
    encoding: "utf8",
  }).trim();
  const agent = execFileSync("cast", ["wallet", "address", "--private-key", agentPrivateKey], {
    encoding: "utf8",
  }).trim();
  const owner = accountFromSecret(stellarSecret);

  // 1. Arbitrum Sepolia: router ETH float.
  console.log("1/4 Check PassportRouter ETH float on Arbitrum Sepolia...");
  console.log(`  Targets: router float ${formatUnits(floatTargetWei, 18, 18)} ETH, vault ${formatUnits(vaultTarget7, 7, 7)} USDC`);
  let ethFloat = firstUint(castCall(arbRpcUrl, arb.router, "ethFloat()(uint256)"));
  if (ethFloat < floatTargetWei) {
    const gasReserve = 500_000_000_000_000n; // 0.0005 ETH
    const toTarget = floatTargetWei - ethFloat;
    const toMinimum = ETH_FLOAT_MIN_WEI - ethFloat;
    const deployerBalance = castBalanceWei(arbRpcUrl, deployer);
    let topUp: bigint | null = null;
    if (deployerBalance >= toTarget + gasReserve) {
      topUp = toTarget;
    } else if (ethFloat < ETH_FLOAT_MIN_WEI) {
      if (deployerBalance >= toMinimum + gasReserve) {
        topUp = toMinimum;
      } else {
        throw new Error(
          `Deployer ${deployer} has ${formatUnits(deployerBalance, 18)} ETH on Arbitrum Sepolia. It needs at least ${formatUnits(toMinimum + gasReserve, 18)} ETH (router float top-up to the 0.005 ETH minimum plus gas). Get test ETH from a faucet, for example https://www.alchemy.com/faucets/arbitrum-sepolia , https://faucet.quicknode.com/arbitrum/sepolia or https://faucets.chain.link/arbitrum-sepolia , then run npm run fund again.`,
        );
      }
    } else {
      console.log(
        `  Warning: deployer ${deployer} has ${formatUnits(deployerBalance, 18)} ETH; it cannot top the router to ${formatUnits(floatTargetWei, 18, 18)} ETH (needs ${formatUnits(toTarget + gasReserve, 18, 18)} ETH).`,
      );
    }
    if (topUp !== null) {
      console.log(
        `  Funding router with ${formatUnits(topUp, 18)} ETH from ${deployer}...`,
      );
      castSend(arbRpcUrl, evmPrivateKey, [
        arb.router,
        "fundGas()",
        "--value",
        topUp.toString(),
      ]);
      ethFloat = firstUint(castCall(arbRpcUrl, arb.router, "ethFloat()(uint256)"));
    }
  }
  console.log(
    `  Router ETH float: ${formatUnits(ethFloat, 18)} ETH${ethFloat < ETH_FLOAT_MIN_WEI ? " (below 0.005 ETH minimum)" : ethFloat < floatTargetWei ? " (below target)" : ""}`,
  );

  // 2. Stellar seller trustline. Seller defaults to the Stellar owner.
  const operatorSecret = process.env.OPERATOR_STELLAR_SECRET;
  const operatorAddress = operatorSecret ? accountFromSecret(operatorSecret) : "";
  let seller = stellar.seller || owner;
  if (!stellar.seller) {
    stellar.seller = seller;
    console.log("  stellar.seller was empty; using the Stellar owner as the temporary seller.");
  }
  if (!/^G[A-Z2-7]{55}$/.test(seller)) {
    throw new Error(`stellar.seller is not a G... account address: ${seller}`);
  }

  console.log("2/4 Check Stellar accounts and USDC trustlines...");
  await ensureAccount(owner);
  await ensureTrustline({ address: owner, secret: stellarSecret, issuer: usdcIssuer, rpcUrl: stellarRpcUrl, passphrase });

  if (seller === owner) {
    // Owner trustline is already set above.
  } else {
    const sellerSecret =
      operatorSecret && operatorAddress === seller
        ? operatorSecret
        : null;
    try {
      if (!sellerSecret) await ensureAccount(seller);
    } catch (error) {
      throw new Error(
        `Seller account ${seller} is not active on Stellar testnet and no secret is configured to fund or sign for it. Create it with Friendbot (${FRIENDBOT_URL}?addr=${seller}) or set stellar.seller to the Stellar owner. Detail: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await ensureTrustline({ address: seller, secret: sellerSecret, issuer: usdcIssuer, rpcUrl: stellarRpcUrl, passphrase });
  }
  console.log(`  Owner:  ${owner}`);
  console.log(`  Seller: ${seller} (USDC trustline ready)`);

  // 3. Stellar vault USDC.
  console.log("3/4 Fund the PassportSettlement USDC vault...");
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
  let vault = readVault();
  if (vault < vaultTarget7) {
    const deficit = vaultTarget7 - vault;
    let ownerUsdc = sacBalance7({
      usdcSac: stellar.usdcSac,
      account: owner,
      source: owner,
      rpcUrl: stellarRpcUrl,
      passphrase,
    });
    if (ownerUsdc < deficit) {
      await swapXlmToUsdc({
        address: owner,
        secret: stellarSecret,
        issuer: usdcIssuer,
        needed7: deficit - ownerUsdc,
        rpcUrl: stellarRpcUrl,
        passphrase,
      });
      ownerUsdc = sacBalance7({
        usdcSac: stellar.usdcSac,
        account: owner,
        source: owner,
        rpcUrl: stellarRpcUrl,
        passphrase,
      });
    }
    if (ownerUsdc < deficit) {
      throw new Error(
        `Stellar owner ${owner} has ${formatUnits(ownerUsdc, 7)} USDC after the swap. It needs ${formatUnits(deficit, 7)} USDC to fund the vault.`,
      );
    }
    console.log(`  Moving ${formatUnits(deficit, 7)} USDC from ${owner} into the vault...`);
    stellarInvoke({
      id: stellar.settlement,
      source: stellarSecret,
      rpcUrl: stellarRpcUrl,
      passphrase,
      send: true,
      fn: "fund",
      args: ["--amount7", deficit.toString()],
    });
    vault = readVault();
  }
  console.log(`  Vault balance: ${formatUnits(vault, 7)} USDC`);
  if (vault < VAULT_MIN7) {
    throw new Error("Vault is below the 5 USDC warning floor.");
  }

  // 4. Demo agent balances.
  console.log("4/4 Check the demo agent balances on Arbitrum Sepolia...");
  const agentUsdc = firstUint(
    castCall(arbRpcUrl, arb.usdc, "balanceOf(address)(uint256)", [agent]),
  );
  const agentEth = castBalanceWei(arbRpcUrl, agent);
  console.log(`  Agent address: ${agent}`);
  console.log(`  Agent USDC:    ${formatUnits(agentUsdc, 6)} USDC`);
  console.log(`  Agent ETH:     ${formatUnits(agentEth, 18)} ETH`);
  if (agentUsdc < AGENT_USDC_WARN6) {
    console.log(
      `  Warning: agent has less than 1 USDC. Get test USDC at https://faucet.circle.com (Arbitrum Sepolia).`,
    );
  }
  if (agentEth === 0n) {
    console.log(
      `  Warning: agent has no Arbitrum Sepolia ETH for gas. Fund ${agent} from a faucet before npm run gate:pay.`,
    );
  }

  writeFileSync(deploymentsPath, `${JSON.stringify(deployments, null, 2)}\n`);

  console.log("");
  console.log("Funding checks done.");
  console.log("Next: npm run doctor");
  const exitCode = routerFloatExitCode(ethFloat, floatTargetWei);
  if (exitCode !== 0) {
    console.log(
      `Warning: router ETH float is ${formatUnits(ethFloat, 18)} ETH, below the requested ${formatUnits(floatTargetWei, 18, 18)} ETH target.`,
    );
    process.exitCode = exitCode;
  }
  if (ethFloat < ETH_FLOAT_MIN_WEI) {
    console.log("Warning: router ETH float is below 0.005 ETH. Run npm run fund again.");
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath && import.meta.url === invokedPath) {
  main().catch((error: unknown) => {
    console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  });
}
