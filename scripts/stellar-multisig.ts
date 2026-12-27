/**
 * Enable 2-signature multisig on the Stellar owner/seller account.
 *
 * Desired account state:
 *   - master key (STELLAR_DEPLOY_SECRET) weight 1 (unchanged)
 *   - second signer (STELLAR_OWNER2_SECRET public key) weight 1
 *   - thresholds: low 1, medium 2, high 2
 *
 * After this, contract admin/invoke and account management need both keys.
 * Read-only simulations still work with one key.
 *
 * Usage:
 *   npm run multisig:stellar -- --dry-run   (default: show planned state)
 *   npm run multisig:stellar -- --apply     (submit the SetOptions transaction)
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Horizon,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentsPath = resolve(root, "deployments/testnet.json");

type Deployments = {
  stellar: {
    networkPassphrase: string;
    rpcUrl: string;
    seller: string;
  };
};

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

function redactSecrets(text: string): string {
  let out = text;
  for (const name of ["STELLAR_DEPLOY_SECRET", "STELLAR_OWNER2_SECRET"]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

loadEnv();
process.on("uncaughtException", (error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
process.on("unhandledRejection", (error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});

const deployments = JSON.parse(readFileSync(deploymentsPath, "utf8")) as Deployments;
const stellar = deployments.stellar;
const secret = requireEnv("STELLAR_DEPLOY_SECRET");
const secret2 = requireEnv("STELLAR_OWNER2_SECRET");
const horizonUrl = process.env.STELLAR_HORIZON_URL || "https://horizon-testnet.stellar.org";
const passphrase = stellar.networkPassphrase || "Test SDF Network ; September 2015";
const apply = process.argv.includes("--apply");

let owner1: Keypair;
let owner2: Keypair;
try {
  owner1 = Keypair.fromSecret(secret);
  owner2 = Keypair.fromSecret(secret2);
} catch {
  throw new Error("STELLAR_DEPLOY_SECRET or STELLAR_OWNER2_SECRET is not a valid Stellar secret key.");
}
if (owner1.publicKey() !== stellar.seller) {
  throw new Error(
    `STELLAR_DEPLOY_SECRET resolves to ${owner1.publicKey()}, not deployments.stellar.seller ${stellar.seller}.`,
  );
}
if (owner1.publicKey() === owner2.publicKey()) {
  throw new Error("STELLAR_OWNER2_SECRET must be a different key from the owner.");
}

const server = new Horizon.Server(horizonUrl);

async function describe(label: string): Promise<Record<string, unknown>> {
  const account = await server.loadAccount(stellar.seller);
  const signers = account.signers.map((s) => ({ key: s.key, weight: s.weight, type: s.type }));
  const thresholds = account.thresholds;
  console.log(`${label} ${stellar.seller}`);
  console.log(`  thresholds: low=${thresholds.low_threshold} medium=${thresholds.med_threshold} high=${thresholds.high_threshold}`);
  for (const signer of signers) console.log(`  signer: ${signer.key} weight=${signer.weight} (${signer.type})`);
  return { thresholds, signers };
}

async function main(): Promise<void> {
  await describe("Current Stellar owner account:");
  console.log(`Second owner public key: ${owner2.publicKey()}`);

  if (!apply) {
    console.log("");
    console.log("Dry run. Planned change: add the second signer with weight 1, set thresholds low=1, medium=2, high=2.");
    console.log("Run with --apply to submit it. Keep both secrets safe: after this, owner actions need both signatures.");
    return;
  }

  const account = await server.loadAccount(stellar.seller);
  const existing = account.signers.find((s) => s.key === owner2.publicKey());
  if (existing && existing.weight === 1) {
    console.log(`Second signer already present with weight 1.`);
  }
  const transaction = new TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: passphrase,
  })
    .addOperation(
      Operation.setOptions({
        signer: { ed25519PublicKey: owner2.publicKey(), weight: 1 },
        lowThreshold: 1,
        medThreshold: 2,
        highThreshold: 2,
      }),
    )
    .setTimeout(180)
    .build();
  transaction.sign(owner1);
  try {
    const response = await server.submitTransaction(transaction);
    console.log(`SetOptions transaction submitted: https://stellar.expert/explorer/testnet/tx/${response.hash}`);
  } catch (error) {
    const extras = (error as { response?: { data?: { extras?: unknown } } })?.response?.data?.extras;
    throw new Error(
      `SetOptions submission failed: ${extras ? JSON.stringify(extras) : error instanceof Error ? error.message : String(error)}`,
    );
  }

  const after = (await describe("Updated Stellar owner account:")) as {
    thresholds: { low_threshold: number; med_threshold: number; high_threshold: number };
    signers: Array<{ key: string; weight: number }>;
  };
  if (
    after.thresholds.low_threshold !== 1 ||
    after.thresholds.med_threshold !== 2 ||
    after.thresholds.high_threshold !== 2 ||
    !after.signers.some((s) => s.key === owner2.publicKey() && s.weight === 1) ||
    !after.signers.some((s) => s.key === owner1.publicKey() && s.weight === 1)
  ) {
    throw new Error("Stellar account thresholds/signers do not match the planned 2-signature setup.");
  }
  console.log("Stellar owner account now needs 2 signatures for medium/high threshold operations.");
}

main().catch((error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
