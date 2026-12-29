/**
 * Prepare/deploy an OpenZeppelin TimelockController for Passport 402 on
 * Arbitrum Sepolia.
 *
 * The Safe 2-of-3 is the proposer, canceller and executor. The admin role is
 * left disabled at deploy time (admin = address(0)); the timelock administers
 * itself only through scheduled and delayed operations. The router owner is
 * not changed by this script.
 *
 * Local planning is the default. Pass `--broadcast` to send transactions and
 * record the result in deployments/testnet.json. The Safe address comes from
 * --safe, SAFE_ADDRESS, or deployments/testnet.json arbitrumSepolia.safe2of3.
 * The delay comes from --delay or TIMELOCK_DELAY_SECONDS (default 86400 s).
 * DEPLOYER_PRIVATE_KEY is required only for --broadcast.
 *
 * Usage:
 *   npm run deploy-timelock -- --safe 0x... [--delay 86400] [--broadcast]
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
  loadForgeBytecode,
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

  const delayRaw = (argValue("--delay") ?? process.env.TIMELOCK_DELAY_SECONDS ?? "86400").trim();
  if (!/^\d+$/.test(delayRaw) || BigInt(delayRaw) <= 0n) {
    throw new Error("Timelock delay must be a positive number of seconds.");
  }

  const bytecode = loadForgeBytecode(root, "TimelockController.sol/TimelockController.json");
  const encodedArgs = cast([
    "abi-encode",
    "constructor(uint256,address[],address[],address)",
    delayRaw,
    `[${safe}]`,
    `[${safe}]`,
    ZERO_ADDRESS,
  ]);
  const deployData = `${bytecode}${encodedArgs.slice(2)}`;

  console.log(`OpenZeppelin TimelockController ${broadcast ? "deployment" : "plan"} (Arbitrum Sepolia)`);
  console.log(`  min delay:  ${delayRaw} seconds`);
  console.log(`  proposer:   ${safe} (Safe 2-of-3)`);
  console.log(`  canceller:  ${safe} (Safe 2-of-3)`);
  console.log(`  executor:   ${safe} (Safe 2-of-3)`);
  console.log(`  admin:      ${ZERO_ADDRESS} (disabled; timelock is self-admin only)`);
  console.log(`  deploy data length: ${(deployData.length - 2) / 2} bytes`);

  if (!broadcast) {
    console.log("Dry run only. No RPC call and no transaction sent. Pass --broadcast to deploy.");
    return;
  }

  const chainId = Number(arb.chainId ?? 421614);
  if (chainId !== 421614) {
    throw new Error(`Expected Arbitrum Sepolia chain ID 421614, found ${chainId}.`);
  }
  const rpcUrl = process.env.ARBITRUM_RPC_URL || DEFAULT_ARBITRUM_SEPOLIA_RPC;
  assertChainId(rpcUrl, 421614);

  const privateKey = assertPrivateKey(requireEnv("DEPLOYER_PRIVATE_KEY"), "DEPLOYER_PRIVATE_KEY");
  const deployer = deriveAddress(privateKey);
  console.log(`  deployer:   ${deployer}`);

  const receipt = castSend(privateKey, rpcUrl, ["--create", deployData]);
  const timelock = receipt.contractAddress;
  if (!timelock) throw new Error("TimelockController deploy returned no contractAddress.");
  assertAddress(timelock, "TimelockController address");

  const onchainDelay = String(
    cast(["call", timelock, "getMinDelay()(uint256)", "--rpc-url", rpcUrl]),
  ).trim();
  if (onchainDelay !== delayRaw) {
    throw new Error(`Timelock minDelay verification failed: ${onchainDelay}.`);
  }

  arb.timelock = timelock;
  arb.timelockDelaySeconds = Number(delayRaw);
  arb.timelockSafe = safe;
  arb.timelockAdmin = ZERO_ADDRESS;
  writeDeployment(root, deployment);

  const date = new Date().toISOString().slice(0, 10);
  appendEvidence(
    root,
    `- ${date} - deploy OpenZeppelin TimelockController on Arbitrum Sepolia: \`${timelock}\` (delay ${delayRaw}s, proposer/canceller/executor Safe \`${safe}\`, admin disabled) - tx https://sepolia.arbiscan.io/tx/${receipt.transactionHash}`,
  );

  console.log("");
  console.log("TimelockController deployed on Arbitrum Sepolia");
  console.log(`  timelock: ${timelock}`);
  console.log(`  tx:       https://sepolia.arbiscan.io/tx/${receipt.transactionHash}`);
  console.log(
    "Router ownership is unchanged. Moving ownership to this timelock needs a separate owner action.",
  );
}

try {
  main();
} catch (error: unknown) {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error), SECRET_ENV));
  process.exit(1);
}
