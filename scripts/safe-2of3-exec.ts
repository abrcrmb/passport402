/**
 * Execute one Safe 2-of-3 transaction on Arbitrum Sepolia with two owner keys.
 *
 * Safe has no on-chain propose step in this flow: the script reads the Safe
 * nonce and transaction hash, signs the EIP-712 Safe transaction hash with two
 * distinct owner keys, sorts the signatures by owner address (Safe requires
 * ascending owner order), and calls `execTransaction`.
 *
 * Dry run is the default: it reads the Safe nonce/owners/hash (RPC read only),
 * prints the signer addresses and Safe transaction hash, and does not sign or
 * send a transaction. Pass `--broadcast` to sign and send.
 *
 * Keys are read from SAFE_OWNER_1_PRIVATE_KEY, SAFE_OWNER_2_PRIVATE_KEY and
 * SAFE_OWNER_3_PRIVATE_KEY; any two owner keys are enough. The Safe address
 * comes from --safe, SAFE_ADDRESS, or deployments/testnet.json
 * arbitrumSepolia.safe2of3.
 *
 * Usage:
 *   npm run safe-2of3-exec -- --to 0x... [--value 0] [--data 0x...]
 *     [--operation 0|1] [--nonce <n>] [--safe 0x...] [--broadcast]
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  argValue,
  assertAddress,
  assertPrivateKey,
  cast,
  castSend,
  deriveAddress,
  hasFlag,
  loadEnv,
  parseJson,
  readDeployment,
  redactSecrets,
  requireTestnetDeployment,
  DEFAULT_ARBITRUM_SEPOLIA_RPC,
  ZERO_ADDRESS,
} from "./lib/evm-governance.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET_ENV = [
  "SAFE_OWNER_1_PRIVATE_KEY",
  "SAFE_OWNER_2_PRIVATE_KEY",
  "SAFE_OWNER_3_PRIVATE_KEY",
];

function main(): void {
  loadEnv(root);
  const broadcast = hasFlag("--broadcast");
  const deployment = readDeployment(root);
  requireTestnetDeployment(deployment);
  const arb = deployment.arbitrumSepolia;

  const safeRaw = argValue("--safe") ?? process.env.SAFE_ADDRESS ?? arb.safe2of3;
  if (typeof safeRaw !== "string" || !safeRaw.trim()) {
    throw new Error(
      "Safe address missing. Pass --safe 0x..., set SAFE_ADDRESS, or deploy Safe first with npm run deploy-safe.",
    );
  }
  const safe = assertAddress(safeRaw, "Safe address");

  const toRaw = argValue("--to");
  if (!toRaw) {
    throw new Error(
      "Usage: npm run safe-2of3-exec -- --to 0x... [--value 0] [--data 0x...] [--operation 0|1] [--nonce <n>] [--broadcast]",
    );
  }
  const to = assertAddress(toRaw, "--to");
  const value = (argValue("--value") ?? "0").trim();
  if (!/^\d+$/.test(value)) throw new Error("--value must be an unsigned integer in wei.");
  const data = (argValue("--data") ?? "0x").trim();
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(data)) {
    throw new Error("--data must be 0x-prefixed even-length hex.");
  }
  const operationRaw = (argValue("--operation") ?? "0").trim();
  if (operationRaw !== "0" && operationRaw !== "1") {
    throw new Error("--operation must be 0 (call) or 1 (delegatecall).");
  }
  const operation = Number(operationRaw);
  const rpcUrl = process.env.ARBITRUM_RPC_URL || DEFAULT_ARBITRUM_SEPOLIA_RPC;

  const keyEnvNames = [
    "SAFE_OWNER_1_PRIVATE_KEY",
    "SAFE_OWNER_2_PRIVATE_KEY",
    "SAFE_OWNER_3_PRIVATE_KEY",
  ];
  const signers = keyEnvNames
    .filter((name) => Boolean(process.env[name]))
    .map((name) => {
      const privateKey = assertPrivateKey(String(process.env[name]), name);
      return { name, privateKey, address: deriveAddress(privateKey) };
    });
  if (signers.length < 2) {
    throw new Error(
      "Set at least two of SAFE_OWNER_1_PRIVATE_KEY, SAFE_OWNER_2_PRIVATE_KEY, SAFE_OWNER_3_PRIVATE_KEY.",
    );
  }
  if (new Set(signers.map((signer) => signer.address.toLowerCase())).size !== signers.length) {
    throw new Error("Safe signer keys must derive distinct owner addresses.");
  }

  const ownersRaw = parseJson(
    cast(["call", safe, "getOwners()(address[])", "--rpc-url", rpcUrl, "--json"]),
  );
  const owners = Array.isArray(ownersRaw) ? ownersRaw.map(String) : [];
  const ownerSet = new Set(owners.map((owner) => owner.toLowerCase()));
  const eligible = signers
    .filter((signer) => ownerSet.has(signer.address.toLowerCase()))
    .sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
  if (eligible.length < 2) {
    throw new Error(
      `Need at least two owner keys for Safe ${safe}. Owner keys found: ${eligible.map((s) => s.address).join(", ") || "none"}.`,
    );
  }
  const chosen = eligible.slice(0, 2);

  const nonce = (
    argValue("--nonce") ?? cast(["call", safe, "nonce()(uint256)", "--rpc-url", rpcUrl])
  ).trim();
  if (!/^\d+$/.test(nonce)) throw new Error("--nonce must be an unsigned integer.");

  const safeTxHash = cast([
    "call",
    safe,
    "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)",
    to,
    value,
    data,
    String(operation),
    "0",
    "0",
    "0",
    ZERO_ADDRESS,
    ZERO_ADDRESS,
    nonce,
    "--rpc-url",
    rpcUrl,
  ]).trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(safeTxHash)) {
    throw new Error("Safe getTransactionHash returned an unexpected value.");
  }

  console.log(`Safe 2-of-3 transaction ${broadcast ? "execution" : "dry run"} (Arbitrum Sepolia)`);
  console.log(`  safe:        ${safe}`);
  console.log(`  to:          ${to}`);
  console.log(`  value:       ${value} wei`);
  console.log(`  operation:   ${operation === 0 ? "call" : "delegatecall"}`);
  console.log(`  nonce:       ${nonce}`);
  console.log(`  signers:     ${chosen.map((signer) => signer.address).join(", ")}`);
  console.log(`  safeTxHash:  ${safeTxHash}`);
  if (operation === 1) {
    console.log("  warning:     delegatecall lets the target change Safe storage; verify the target.");
  }

  if (!broadcast) {
    console.log("Dry run only. No signatures sent and no transaction sent. Pass --broadcast to execute.");
    return;
  }

  const signed = chosen
    .map((signer) => {
      const signature = cast([
        "wallet",
        "sign",
        "--no-hash",
        "--private-key",
        signer.privateKey,
        safeTxHash,
      ]).trim();
      if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) {
        throw new Error(`Unexpected signature format for signer ${signer.address}.`);
      }
      return { ...signer, signature };
    })
    .sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
  const signatures = `0x${signed.map((signer) => signer.signature.slice(2)).join("")}`;

  const receipt = castSend(signed[0].privateKey, rpcUrl, [
    safe,
    "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)",
    to,
    value,
    data,
    String(operation),
    "0",
    "0",
    "0",
    ZERO_ADDRESS,
    ZERO_ADDRESS,
    signatures,
  ]);
  console.log("");
  console.log(`Safe transaction executed: ${receipt.transactionHash}`);
}

try {
  main();
} catch (error: unknown) {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error), SECRET_ENV));
  process.exit(1);
}
