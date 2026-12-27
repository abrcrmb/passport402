/**
 * Deploy PassportRouter on Arbitrum Sepolia.
 *
 * Reads LayerZero/USDC settings from deployments/testnet.json, builds the
 * Foundry project, deploys with cast, then writes the router address back to
 * deployments/testnet.json. Needs DEPLOYER_PRIVATE_KEY (testnet only).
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
    eid: number;
    endpointV2: string;
    usdc: string;
    router: string;
    optionsHex: string;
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
const stellar = deployments.stellar;
const rpcUrl = process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
const privateKey = requireEnv("DEPLOYER_PRIVATE_KEY");

if (!/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
  throw new Error("DEPLOYER_PRIVATE_KEY must be a 0x-prefixed 32-byte testnet key.");
}
if (!arb.endpointV2 || !arb.usdc) {
  throw new Error("deployments/testnet.json is missing arbitrumSepolia.endpointV2 or usdc.");
}
if (!arb.optionsHex) {
  throw new Error(
    "arbitrumSepolia.optionsHex is empty. Set the type-3 options hex in deployments/testnet.json (500000 lzReceive gas, proven in spike S2).",
  );
}
if (!stellar.eid) {
  throw new Error("deployments/testnet.json is missing stellar.eid.");
}

console.log("Building PassportRouter...");
execFileSync("forge", ["build"], { cwd: contractsEvm, stdio: "inherit" });

const artifactPath = resolve(contractsEvm, "out/PassportRouter.sol/PassportRouter.json");
if (!existsSync(artifactPath)) {
  throw new Error("Forge artifact missing. Run npm run build:evm first.");
}
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as {
  bytecode?: { object?: string } | string;
};
const bytecode =
  typeof artifact.bytecode === "string" ? artifact.bytecode : (artifact.bytecode?.object ?? "");
if (!bytecode || bytecode === "0x") {
  throw new Error("PassportRouter bytecode is empty in the Forge artifact.");
}

const deployer = execFileSync("cast", ["wallet", "address", "--private-key", privateKey], {
  encoding: "utf8",
}).trim();
if (!/^0x[0-9a-fA-F]{40}$/.test(deployer)) {
  throw new Error("Could not derive the deployer address from DEPLOYER_PRIVATE_KEY.");
}
// Initial owner defaults to the deployer. Set ROUTER_OWNER to a multisig address to deploy owned by it.
const owner = (process.env.ROUTER_OWNER ?? deployer).trim();
if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) {
  throw new Error("ROUTER_OWNER is not a valid 20-byte EVM address.");
}

// Constructor: initialOwner, endpoint, usdc, stellarEid, stellarPeer, options.
// Peer starts at zero and is set by set-peers after deploy:stellar.
const zeroPeer = `0x${"0".repeat(64)}`;
const encodedArgs = execFileSync(
  "cast",
  [
    "abi-encode",
    "constructor(address,address,address,uint32,bytes32,bytes)",
    owner,
    arb.endpointV2,
    arb.usdc,
    String(stellar.eid),
    zeroPeer,
    arb.optionsHex,
  ],
  { encoding: "utf8" },
).trim();
if (!encodedArgs.startsWith("0x")) {
  throw new Error("cast abi-encode returned unexpected output.");
}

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
  throw new Error(`PassportRouter deploy failed (status ${String(receipt.status)}).`);
}
if (!receipt.contractAddress || !receipt.transactionHash) {
  throw new Error("cast send output has no contractAddress or transactionHash.");
}

const router = receipt.contractAddress;
const txHash = receipt.transactionHash;
arb.router = router;
writeFileSync(deploymentsPath, `${JSON.stringify(deployments, null, 2)}\n`);

const date = new Date().toISOString().slice(0, 10);
appendEvidence(
  `- ${date} - deploy PassportRouter on Arbitrum Sepolia: \`${router}\` - tx https://sepolia.arbiscan.io/tx/${txHash}`,
);

console.log("");
console.log("PassportRouter deployed on Arbitrum Sepolia");
console.log(`  owner:   ${owner}`);
console.log(`  router:  ${router}`);
console.log(`  tx:      https://sepolia.arbiscan.io/tx/${txHash}`);
console.log(`  peer:    ${zeroPeer} (set by npm run set-peers)`);
console.log("Next: npm run deploy:stellar");
