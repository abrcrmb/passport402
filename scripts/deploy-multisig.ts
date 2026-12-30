/**
 * Deploy PassportOwnerMultisig (2-of-2) on Arbitrum Sepolia.
 *
 * Owners: the deployer (DEPLOYER_PRIVATE_KEY) and MULTISIG_OWNER_2 (address).
 * Threshold: 2. Owner rotation is available only through confirmed self-calls.
 * Writes the multisig address and owner list to deployments/testnet.json.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentsPath = resolve(root, "deployments/testnet.json");
const evidencePath = resolve(root, "docs/evidence.md");
const contractsEvm = resolve(root, "contracts-evm");

type Deployments = {
  arbitrumSepolia: {
    chainId: number;
    router: string;
    optionsHex: string;
    ownerMultisig?: string;
    owner2?: string;
    multisigThreshold?: number;
    multisigOwners?: string[];
  };
  stellar: { eid: number };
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

function appendEvidence(line: string): void {
  const current = existsSync(evidencePath) ? readFileSync(evidencePath, "utf8") : "";
  const prefix = current.length === 0 ? "" : current.endsWith("\n") ? "" : "\n";
  writeFileSync(evidencePath, `${current}${prefix}${line}\n`);
}

function redactSecrets(text: string): string {
  let out = text;
  for (const name of ["DEPLOYER_PRIVATE_KEY", "OWNER2_PRIVATE_KEY"]) {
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
const arb = deployments.arbitrumSepolia;
const privateKey = requireEnv("DEPLOYER_PRIVATE_KEY");
const owner2 = requireEnv("MULTISIG_OWNER_2").trim();
const rpcUrl = process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";

if (!/^0x[0-9a-fA-F]{40}$/.test(owner2)) {
  throw new Error("MULTISIG_OWNER_2 must be a 20-byte EVM address.");
}

const deployer = execFileSync("cast", ["wallet", "address", "--private-key", privateKey], {
  encoding: "utf8",
}).trim();
if (!/^0x[0-9a-fA-F]{40}$/.test(deployer)) {
  throw new Error("Could not derive the deployer address from DEPLOYER_PRIVATE_KEY.");
}
if (deployer.toLowerCase() === owner2.toLowerCase()) {
  throw new Error("MULTISIG_OWNER_2 must be a different address from the deployer.");
}

const artifactPath = resolve(contractsEvm, "out/PassportOwnerMultisig.sol/PassportOwnerMultisig.json");
if (!existsSync(artifactPath)) {
  throw new Error("Forge artifact missing. Run npm run build:evm first.");
}
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as {
  bytecode?: { object?: string } | string;
};
const bytecode =
  typeof artifact.bytecode === "string" ? artifact.bytecode : (artifact.bytecode?.object ?? "");
if (!bytecode || bytecode === "0x") {
  throw new Error("PassportOwnerMultisig bytecode is empty in the Forge artifact.");
}

const owners = [deployer, owner2];
const encodedArgs = execFileSync(
  "cast",
  ["abi-encode", "constructor(address[],uint256)", `[${owners.join(",")}]`, "2"],
  { encoding: "utf8" },
).trim();
if (!encodedArgs.startsWith("0x")) throw new Error("cast abi-encode returned unexpected output.");

const data = `${bytecode}${encodedArgs.slice(2)}`;
const output = execFileSync(
  "cast",
  ["send", "--rpc-url", rpcUrl, "--private-key", privateKey, "--json", "--create", data],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);
const receipt = JSON.parse(output) as {
  status?: string;
  contractAddress?: string;
  transactionHash?: string;
};
if (receipt.status !== "0x1" && receipt.status !== "1") {
  throw new Error(`PassportOwnerMultisig deploy failed (status ${String(receipt.status)}).`);
}
if (!receipt.contractAddress || !receipt.transactionHash) {
  throw new Error("cast send output has no contractAddress or transactionHash.");
}

const multisig = receipt.contractAddress;
const txHash = receipt.transactionHash;
arb.ownerMultisig = multisig;
arb.owner2 = owner2;
arb.multisigThreshold = 2;
arb.multisigOwners = owners;
writeFileSync(deploymentsPath, `${JSON.stringify(deployments, null, 2)}\n`);

const date = new Date().toISOString().slice(0, 10);
appendEvidence(
  `- ${date} - deploy PassportOwnerMultisig (2-of-2 starting owners \`${deployer}\` and \`${owner2}\`, owner rotation via confirmed self-call) on Arbitrum Sepolia: \`${multisig}\` - tx https://sepolia.arbiscan.io/tx/${txHash}`,
);

console.log("");
console.log("PassportOwnerMultisig deployed on Arbitrum Sepolia");
console.log(`  multisig:  ${multisig}`);
console.log(`  owners:    ${owners.join(", ")}`);
console.log(`  threshold: 2`);
console.log(`  tx:        https://sepolia.arbiscan.io/tx/${txHash}`);
console.log("Next: transfer the new router ownership to this multisig.");
