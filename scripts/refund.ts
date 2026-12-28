/**
 * Refund an undelivered Passport payment on Arbitrum Sepolia.
 *
 * Refunds are operator-run and owner-gated. On the v2 router the owner is the
 * PassportOwnerMultisig (2-of-2). This script:
 *   1. Reads the on-chain payment record (payer, amount, refunded).
 *   2. Refuses if Stellar `is_paid(invoiceId)` is true.
 *   3. With --tx, refuses if LayerZero Scan reports the message DELIVERED/SUCCEEDED.
 *   4. Proposes, confirms (owner 2) and executes `router.refund(invoiceId)` through
 *      the multisig when the router owner is the multisig, or calls the router
 *      directly when the deployer still owns it.
 *
 * The invoice is not marked un-used on Arbitrum; `used[invoiceId]` stays true,
 * so the same invoice cannot be paid twice. A refunded payment must not be
 * served; do not retry settlement for a refunded invoice.
 *
 * Usage:
 *   npm run refund -- --invoice 0x... [--tx 0x...] [--dry-run] [--no-record]
 *
 * Needs DEPLOYER_PRIVATE_KEY (owner 1) and OWNER2_PRIVATE_KEY (owner 2) for a
 * multisig-owned router. Testnet only.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDeployment } from "../packages/sdk/src/deployment.ts";
import { createStellarReaderFromDeployment } from "../packages/sdk/src/stellar.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidencePath = resolve(root, "docs/evidence.md");
const DEFAULT_SCAN_API = "https://scan-testnet.layerzero-api.com/v1/messages";

type ScanMessage = {
  status?: { name?: string };
  destination?: { status?: string };
  guid?: string;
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
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "OWNER2_PRIVATE_KEY",
    "STELLAR_DEPLOY_SECRET",
    "STELLAR_OWNER2_SECRET",
    "STELLAR_RETRY_SECRET",
  ]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

function argsList(): string[] {
  return process.argv.slice(2);
}

function argValue(name: string): string | undefined {
  const args = argsList();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function appendEvidence(line: string): void {
  const current = existsSync(evidencePath) ? readFileSync(evidencePath, "utf8") : "";
  const prefix = current.length === 0 ? "" : current.endsWith("\n") ? "" : "\n";
  writeFileSync(evidencePath, `${current}${prefix}${line}\n`);
}

function cast(args: string[]): string {
  return execFileSync("cast", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
}

function castSend(privateKey: string, args: string[]): { status: string; transactionHash: string } {
  const output = execFileSync(
    "cast",
    ["send", ...args, "--private-key", privateKey, "--json"],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const receipt = JSON.parse(output) as { status?: string; transactionHash?: string };
  if (!receipt.transactionHash) throw new Error("cast send returned no transactionHash.");
  if (receipt.status !== "0x1" && receipt.status !== "1") {
    throw new Error(`Transaction failed (status ${String(receipt.status)}): ${receipt.transactionHash}`);
  }
  return { status: String(receipt.status), transactionHash: receipt.transactionHash };
}

function parseWord(output: string, index = 0): string {
  return (output.trim().split(/\s+/)[index] ?? "").replace(/^"|"$/g, "");
}

async function main(): Promise<void> {
  const invoiceRaw = argValue("--invoice");
  if (!invoiceRaw) throw new Error("Usage: npm run refund -- --invoice 0x... [--tx 0x...] [--dry-run] [--no-record]");
  const invoiceHex = invoiceRaw.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(invoiceHex)) {
    throw new Error("--invoice must be a 32-byte hex invoice ID.");
  }
  const invoiceId = `0x${invoiceHex}` as `0x${string}`;
  const txArg = argValue("--tx");
  const txHash = txArg?.trim();
  if (txHash && !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new Error("--tx must be a 32-byte hex transaction hash.");
  }
  const dryRun = argsList().includes("--dry-run");
  const noRecord = argsList().includes("--no-record");

  const deployment = loadDeployment();
  if (deployment.network !== "testnet") throw new Error("Refund script only supports testnet deployments.");
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const rpcUrl = process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
  const privateKey1 = requireEnv("DEPLOYER_PRIVATE_KEY");
  const privateKey2 = process.env.OWNER2_PRIVATE_KEY;

  const readPaymentRecord = (): { payer: string; amount6: bigint; refunded: boolean } => {
    const raw = JSON.parse(
      cast(["call", arb.router, "payments(bytes32)(address,uint64,bool)", invoiceId, "--rpc-url", rpcUrl, "--json"]),
    ) as [unknown, unknown, unknown];
    const payerValue = String(raw[0] ?? "");
    const refundedValue = raw[2] === true || String(raw[2]).toLowerCase() === "true";
    return { payer: payerValue, amount6: BigInt(String(raw[1] ?? "0")), refunded: refundedValue };
  };
  const record = readPaymentRecord();
  if (!/^0x[0-9a-fA-F]{40}$/.test(record.payer) || /^0x0{40}$/i.test(record.payer)) {
    throw new Error(`No payment record for invoice ${invoiceId}. Nothing to refund.`);
  }
  if (record.refunded) {
    throw new Error(`Invoice ${invoiceId} was already refunded.`);
  }
  const payer = record.payer;
  const amount6 = record.amount6;
  if (amount6 <= 0n) throw new Error(`Payment record for ${invoiceId} has zero amount.`);
  console.log(`Invoice: ${invoiceId}`);
  console.log(`  payer:  ${payer}`);
  console.log(`  amount: ${Number(amount6) / 1e6} USDC (${amount6.toString()} units)`);

  // Fail closed: Stellar settlement decides whether a payment is delivered.
  const reader = createStellarReaderFromDeployment(deployment, stellar.seller);
  const isPaid = await reader.isPaid(invoiceId);
  if (isPaid) {
    throw new Error(`Stellar is_paid(${invoiceId}) is true. Refund refused: the payment settled and can be served.`);
  }
  console.log(`  Stellar is_paid: false`);

  if (txHash) {
    const scanApi = (process.env.LZ_SCAN_API_URL || DEFAULT_SCAN_API).replace(/\/+$/, "");
    const response = await fetch(`${scanApi}/tx/${txHash}`, { signal: AbortSignal.timeout(30_000) }).catch(
      (error: unknown) => {
        throw new Error(
          `LayerZero Scan request failed: ${error instanceof Error ? error.message : String(error)}. Check the message before refunding.`,
        );
      },
    );
    if (response.status === 404) {
      throw new Error(
        "LayerZero Scan has no record of this transaction yet. Wait for it to appear, or check is_paid and delivery before refunding.",
      );
    }
    if (!response.ok) {
      throw new Error(`LayerZero Scan request failed (HTTP ${response.status}).`);
    }
    const body = (await response.json()) as { data?: ScanMessage[] };
    const messages = Array.isArray(body.data) ? body.data : [];
    const statusText = messages
      .map((m) => `${m.status?.name ?? "UNKNOWN"}/${m.destination?.status ?? "?"}`)
      .join(", ");
    console.log(`  LayerZero Scan status: ${statusText || "no messages"}`);
    const delivered = messages.some(
      (m) => m.status?.name === "DELIVERED" || m.destination?.status === "SUCCEEDED",
    );
    if (delivered) {
      throw new Error("LayerZero Scan reports the message DELIVERED/SUCCEEDED. Refund refused.");
    }
  } else {
    console.log("  No --tx given: relying on Stellar is_paid=false only. Pass --tx to check LayerZero Scan too.");
  }

  const owner = String(
    JSON.parse(cast(["call", arb.router, "owner()(address)", "--rpc-url", rpcUrl, "--json"])),
  );
  const multisig = arb.ownerMultisig;
  const ownerIsMultisig =
    !!multisig && owner.toLowerCase() === multisig.toLowerCase() && !!deployment.arbitrumSepolia.multisigOwners?.length;
  console.log(`  router owner: ${owner}${ownerIsMultisig ? " (PassportOwnerMultisig)" : ""}`);

  if (dryRun) {
    console.log("Dry run only. No transaction sent.");
    return;
  }

  let refundTxHash: string;
  let proposeTxHash: string | null = null;
  let confirmTxHash: string | null = null;
  let executeTxHash: string | null = null;
  if (ownerIsMultisig) {
    if (!privateKey2) {
      throw new Error("OWNER2_PRIVATE_KEY is not set. The multisig refund needs both owner keys.");
    }
    const owner1Address = parseWord(cast(["wallet", "address", "--private-key", privateKey1]), 0);
    const owner2Address = parseWord(cast(["wallet", "address", "--private-key", privateKey2]), 0);
    const owners = deployment.arbitrumSepolia.multisigOwners ?? [];
    const ownerSet = new Set(owners.map((a) => a.toLowerCase()));
    if (!ownerSet.has(owner1Address.toLowerCase()) || !ownerSet.has(owner2Address.toLowerCase())) {
      throw new Error("DEPLOYER_PRIVATE_KEY and OWNER2_PRIVATE_KEY must both be owners of the multisig.");
    }
    if (owner1Address.toLowerCase() === owner2Address.toLowerCase()) {
      throw new Error("The two multisig owner keys must be different.");
    }
    const owner2Eth = BigInt(cast(["balance", owner2Address, "--rpc-url", rpcUrl]).trim());
    if (owner2Eth < 200_000_000_000_000n) {
      throw new Error(
        `Owner 2 ${owner2Address} has only ${Number(owner2Eth) / 1e18} ETH on Arbitrum Sepolia. Fund it with a small amount of test ETH for the confirm() gas before refunding.`,
      );
    }

    const nextIdRaw = JSON.parse(cast(["call", multisig as string, "nextId()(uint256)", "--rpc-url", rpcUrl, "--json"]));
    const proposalId = BigInt(String(nextIdRaw));
    const calldata = cast(["calldata", "refund(bytes32)", invoiceId]);
    console.log(`  multisig proposal id: ${proposalId.toString()}`);

    console.log("1/3 propose refund on multisig (owner 1)...");
    const propose = castSend(privateKey1, [
      multisig as string,
      "propose(address,uint256,bytes)",
      arb.router,
      "0",
      calldata,
      "--rpc-url",
      rpcUrl,
    ]);
    proposeTxHash = propose.transactionHash;
    console.log(`    tx https://sepolia.arbiscan.io/tx/${propose.transactionHash}`);

    console.log("2/3 confirm refund on multisig (owner 2)...");
    const confirm = castSend(privateKey2, [
      multisig as string,
      "confirm(uint256)",
      proposalId.toString(),
      "--rpc-url",
      rpcUrl,
    ]);
    confirmTxHash = confirm.transactionHash;
    console.log(`    tx https://sepolia.arbiscan.io/tx/${confirm.transactionHash}`);

    console.log("3/3 execute refund through multisig (owner 1)...");
    const execute = castSend(privateKey1, [
      multisig as string,
      "execute(uint256)",
      proposalId.toString(),
      "--rpc-url",
      rpcUrl,
    ]);
    executeTxHash = execute.transactionHash;
    refundTxHash = execute.transactionHash;
    console.log(`    tx https://sepolia.arbiscan.io/tx/${execute.transactionHash}`);
  } else {
    const owner1Address = parseWord(cast(["wallet", "address", "--private-key", privateKey1]), 0);
    if (owner1Address.toLowerCase() !== owner.toLowerCase()) {
      throw new Error(
        `Router owner ${owner} is neither the configured multisig nor the deployer ${owner1Address}. Cannot refund from this script.`,
      );
    }
    console.log("Sending direct refund (router owner is the deployer)...");
    const receipt = castSend(privateKey1, [
      arb.router,
      "refund(bytes32)",
      invoiceId,
      "--rpc-url",
      rpcUrl,
    ]);
    refundTxHash = receipt.transactionHash;
    console.log(`  tx https://sepolia.arbiscan.io/tx/${refundTxHash}`);
  }

  if (!readPaymentRecord().refunded) {
    throw new Error("Refund transaction succeeded but payments(invoiceId).refunded is still false.");
  }
  console.log(`Refund complete: ${Number(amount6) / 1e6} USDC returned to ${payer}. payments.refunded = true.`);

  if (!noRecord) {
    const date = new Date().toISOString().slice(0, 10);
    const txText = executeTxHash
      ? `multisig refund: propose tx https://sepolia.arbiscan.io/tx/${proposeTxHash}, confirm tx https://sepolia.arbiscan.io/tx/${confirmTxHash}, execute tx https://sepolia.arbiscan.io/tx/${executeTxHash}`
      : `direct owner refund tx https://sepolia.arbiscan.io/tx/${refundTxHash}`;
    const sourceText = txHash
      ? ` Original payment tx https://sepolia.arbiscan.io/tx/${txHash}; LayerZero Scan showed the message not delivered.`
      : "";
    appendEvidence(
      `- ${date} - refunded undelivered invoice \`${invoiceId}\` on PassportRouter \`${arb.router}\`: ${Number(amount6) / 1e6} USDC returned to payer \`${payer}\` (${amount6.toString()} units). Stellar is_paid was false before refund; payments.refunded=true after; ${txText}.${sourceText}`,
    );
    console.log("Evidence line appended to docs/evidence.md.");
  }
}

main().catch((error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
