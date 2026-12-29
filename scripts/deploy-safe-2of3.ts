/**
 * Prepare/deploy a Safe 2-of-3 on Arbitrum Sepolia.
 *
 * Local planning is the default. It prints the owners, threshold, setup
 * initializer and salt without calling an RPC or sending a transaction. Pass
 * `--broadcast` to deploy the Safe singleton, SafeProxyFactory and the 2-of-3
 * proxy, then record the addresses in deployments/testnet.json.
 *
 * Owners are read from SAFE_OWNER_1, SAFE_OWNER_2 and SAFE_OWNER_3 (distinct
 * addresses). The threshold is fixed at 2. SAFE_SALT_NONCE is optional
 * (default 0). DEPLOYER_PRIVATE_KEY is required only for --broadcast.
 *
 * Usage:
 *   npm run deploy-safe -- [--salt <n>] [--broadcast]
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendEvidence,
  argValue,
  assertAddress,
  assertChainId,
  assertPrivateKey,
  cast,
  castSend,
  deriveAddress,
  hasFlag,
  loadEnv,
  loadSafeBytecode,
  parseJson,
  readDeployment,
  redactSecrets,
  requireEnv,
  requireTestnetDeployment,
  writeDeployment,
  DEFAULT_ARBITRUM_SEPOLIA_RPC,
  ZERO_ADDRESS,
} from "./lib/evm-governance.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SECRET_ENV = ["DEPLOYER_PRIVATE_KEY"];

function main(): void {
  loadEnv(root);
  const broadcast = hasFlag("--broadcast");
  const ownerValues = ["SAFE_OWNER_1", "SAFE_OWNER_2", "SAFE_OWNER_3"].map((name) =>
    requireEnv(name),
  );
  const owners = ownerValues.map((value, index) => assertAddress(value, `SAFE_OWNER_${index + 1}`));
  if (new Set(owners.map((owner) => owner.toLowerCase())).size !== 3) {
    throw new Error("SAFE_OWNER_1, SAFE_OWNER_2 and SAFE_OWNER_3 must be three distinct addresses.");
  }
  const threshold = 2;

  const saltNonce = (argValue("--salt") ?? process.env.SAFE_SALT_NONCE ?? "0").trim();
  if (!/^\d+$/.test(saltNonce)) {
    throw new Error("Safe salt nonce must be an unsigned integer.");
  }

  const safeBytecode = loadSafeBytecode(root, "Safe.sol/Safe.json");
  const factoryBytecode = loadSafeBytecode(
    root,
    "proxies/SafeProxyFactory.sol/SafeProxyFactory.json",
  );
  const initializer = cast([
    "calldata",
    "setup(address[],uint256,address,bytes,address,address,uint256,address)",
    `[${owners.join(",")}]`,
    String(threshold),
    ZERO_ADDRESS,
    "0x",
    ZERO_ADDRESS,
    ZERO_ADDRESS,
    "0",
    ZERO_ADDRESS,
  ]);

  console.log(`Safe 2-of-3 ${broadcast ? "deployment" : "plan"} (Arbitrum Sepolia)`);
  console.log(`  owners:       ${owners.join(", ")}`);
  console.log(`  threshold:    ${threshold}`);
  console.log(`  salt nonce:   ${saltNonce}`);
  console.log(`  setup data:   ${initializer}`);

  if (!broadcast) {
    console.log("Dry run only. No RPC call and no transaction sent. Pass --broadcast to deploy.");
    return;
  }

  const deployment = readDeployment(root);
  requireTestnetDeployment(deployment);
  const arb = deployment.arbitrumSepolia;
  const chainId = Number(arb.chainId ?? 421614);
  if (chainId !== 421614) {
    throw new Error(`Expected Arbitrum Sepolia chain ID 421614, found ${chainId}.`);
  }
  const rpcUrl = process.env.ARBITRUM_RPC_URL || DEFAULT_ARBITRUM_SEPOLIA_RPC;
  assertChainId(rpcUrl, 421614);

  const privateKey = assertPrivateKey(requireEnv("DEPLOYER_PRIVATE_KEY"), "DEPLOYER_PRIVATE_KEY");
  const deployer = deriveAddress(privateKey);
  console.log(`  deployer:     ${deployer}`);

  const singletonReceipt = castSend(privateKey, rpcUrl, ["--create", safeBytecode]);
  const singleton = singletonReceipt.contractAddress;
  if (!singleton) throw new Error("Safe singleton deploy returned no contractAddress.");

  const factoryReceipt = castSend(privateKey, rpcUrl, ["--create", factoryBytecode]);
  const factory = factoryReceipt.contractAddress;
  if (!factory) throw new Error("SafeProxyFactory deploy returned no contractAddress.");

  const createReceipt = castSend(privateKey, rpcUrl, [
    factory,
    "createProxyWithNonce(address,bytes,uint256)",
    singleton,
    initializer,
    saltNonce,
  ]);
  const proxyTopic = cast(["keccak", "ProxyCreation(address,address)"]).toLowerCase();
  const proxyLog = (createReceipt.logs ?? []).find(
    (log) =>
      log.address?.toLowerCase() === factory.toLowerCase() &&
      log.topics?.[0]?.toLowerCase() === proxyTopic,
  );
  if (!proxyLog?.topics?.[1]) {
    throw new Error("Safe ProxyCreation event not found in the factory transaction.");
  }
  const safe = assertAddress(`0x${proxyLog.topics[1].slice(-40)}`, "Safe proxy address");

  // Confirm the on-chain Safe configuration before recording it.
  const onchainThreshold = String(
    cast(["call", safe, "getThreshold()(uint256)", "--rpc-url", rpcUrl]),
  ).trim();
  if (onchainThreshold !== String(threshold)) {
    throw new Error(`Safe threshold verification failed: ${onchainThreshold}.`);
  }
  const onchainOwnersRaw = parseJson(
    cast(["call", safe, "getOwners()(address[])", "--rpc-url", rpcUrl, "--json"]),
  );
  const onchainOwners = Array.isArray(onchainOwnersRaw) ? onchainOwnersRaw.map(String) : [];
  const expectedSet = new Set(owners.map((owner) => owner.toLowerCase()));
  const actualSet = new Set(onchainOwners.map((owner) => owner.toLowerCase()));
  if (
    actualSet.size !== expectedSet.size ||
    [...expectedSet].some((owner) => !actualSet.has(owner))
  ) {
    throw new Error("Safe owner verification failed after deployment.");
  }

  arb.safe2of3 = safe;
  arb.safeOwners = owners;
  arb.safeThreshold = threshold;
  arb.safeSingleton = singleton;
  arb.safeProxyFactory = factory;
  writeDeployment(root, deployment);

  const date = new Date().toISOString().slice(0, 10);
  appendEvidence(
    root,
    `- ${date} - deploy Safe 2-of-3 on Arbitrum Sepolia: \`${safe}\` (owners ${owners.join(", ")}, threshold 2) - singleton \`${singleton}\`, factory \`${factory}\`, tx https://sepolia.arbiscan.io/tx/${createReceipt.transactionHash}`,
  );

  console.log("");
  console.log("Safe 2-of-3 deployed on Arbitrum Sepolia");
  console.log(`  safe:      ${safe} (tx ${createReceipt.transactionHash})`);
  console.log(`  singleton: ${singleton} (tx ${singletonReceipt.transactionHash})`);
  console.log(`  factory:   ${factory} (tx ${factoryReceipt.transactionHash})`);
  console.log("Next: npm run deploy-timelock -- --safe " + safe);
}

try {
  main();
} catch (error: unknown) {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error), SECRET_ENV));
  process.exit(1);
}
