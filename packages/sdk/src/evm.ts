/** Arbitrum Sepolia reads and writes for PassportRouter and USDC (viem). */
import {
  createPublicClient,
  createWalletClient,
  http,
  maxUint256,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type Account } from "viem/accounts";
import { arbitrumSepolia } from "viem/chains";
import type { Hex } from "./types.ts";

export const DEFAULT_ARBITRUM_RPC_URL = "https://sepolia-rollup.arbitrum.io/rpc";

export const ROUTER_ABI = [
  {
    type: "function",
    name: "pay",
    stateMutability: "payable",
    inputs: [
      { name: "invoiceId", type: "bytes32" },
      { name: "stellarSeller", type: "string" },
      { name: "amount6", type: "uint64" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "quotePay",
    stateMutability: "view",
    inputs: [
      { name: "invoiceId", type: "bytes32" },
      { name: "stellarSeller", type: "string" },
      { name: "amount6", type: "uint64" },
    ],
    outputs: [{ name: "nativeFee", type: "uint256" }],
  },
  {
    type: "function",
    name: "used",
    stateMutability: "view",
    inputs: [{ name: "", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "ethFloat",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "usdcCollected",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "stellarPeer",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "stellarEid",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint32" }],
  },
  {
    type: "function",
    name: "owner",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "payments",
    stateMutability: "view",
    inputs: [{ name: "", type: "bytes32" }],
    outputs: [
      { name: "payer", type: "address" },
      { name: "amount6", type: "uint64" },
      { name: "refunded", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "refund",
    stateMutability: "nonpayable",
    inputs: [{ name: "invoiceId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "transferOwnership",
    stateMutability: "nonpayable",
    inputs: [{ name: "newOwner", type: "address" }],
    outputs: [],
  },
] as const;

export const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

function asHex(value: string, label: string): Hex {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) throw new Error(`${label} must be a 0x-prefixed address.`);
  return value as Hex;
}

function asBytes32(value: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error("invoiceId must be 0x-prefixed 32-byte hex.");
  return value.toLowerCase() as Hex;
}

export function createEvmPublicClient(rpcUrl: string = DEFAULT_ARBITRUM_RPC_URL): PublicClient {
  return createPublicClient({ chain: arbitrumSepolia, transport: http(rpcUrl) });
}

export async function readEthFloat(router: string, rpcUrl?: string): Promise<bigint> {
  const client = createEvmPublicClient(rpcUrl);
  return client.readContract({
    address: asHex(router, "router"),
    abi: ROUTER_ABI,
    functionName: "ethFloat",
  });
}

export async function readUsdcCollected(router: string, rpcUrl?: string): Promise<bigint> {
  const client = createEvmPublicClient(rpcUrl);
  return client.readContract({
    address: asHex(router, "router"),
    abi: ROUTER_ABI,
    functionName: "usdcCollected",
  });
}

export async function readInvoiceUsed(router: string, invoiceId: string, rpcUrl?: string): Promise<boolean> {
  const client = createEvmPublicClient(rpcUrl);
  return client.readContract({
    address: asHex(router, "router"),
    abi: ROUTER_ABI,
    functionName: "used",
    args: [asBytes32(invoiceId)],
  });
}

export async function readStellarPeer(router: string, rpcUrl?: string): Promise<Hex> {
  const client = createEvmPublicClient(rpcUrl);
  const peer = await client.readContract({
    address: asHex(router, "router"),
    abi: ROUTER_ABI,
    functionName: "stellarPeer",
  });
  return peer.toLowerCase() as Hex;
}

export async function readUsdcBalance(usdc: string, account: string, rpcUrl?: string): Promise<bigint> {
  const client = createEvmPublicClient(rpcUrl);
  return client.readContract({
    address: asHex(usdc, "usdc"),
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [asHex(account, "account")],
  });
}

export async function readUsdcAllowance(
  usdc: string,
  owner: string,
  spender: string,
  rpcUrl?: string,
): Promise<bigint> {
  const client = createEvmPublicClient(rpcUrl);
  return client.readContract({
    address: asHex(usdc, "usdc"),
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [asHex(owner, "owner"), asHex(spender, "spender")],
  });
}

export async function quotePay(
  router: string,
  invoiceId: string,
  seller: string,
  amount6: bigint,
  rpcUrl?: string,
  from?: string,
): Promise<bigint> {
  const client = createEvmPublicClient(rpcUrl);
  return client.readContract({
    address: asHex(router, "router"),
    abi: ROUTER_ABI,
    functionName: "quotePay",
    args: [asBytes32(invoiceId), seller, amount6],
    ...(from ? { account: asHex(from, "from") } : {}),
  });
}

export interface PayForInvoiceOptions {
  /** Testnet EVM account. Use privateKey for a local key or account for a KMS-backed account. */
  account?: Account;
  privateKey?: Hex;
  router: string;
  usdc: string;
  invoiceId: string;
  seller: string;
  amount6: bigint;
  /** Optional ETH sent with `pay` to cover the LayerZero fee. Zero uses the router float. */
  lzFeeWei?: bigint;
  rpcUrl?: string;
  /** Approve max USDC once instead of the exact amount. Default: true. */
  approveMax?: boolean;
  /** Wait for the payment receipt. Default: true. */
  waitForReceipt?: boolean;
}

export interface PayForInvoiceResult {
  txHash: Hex;
  approved: boolean;
  account: Hex;
}

export async function payForInvoice(options: PayForInvoiceOptions): Promise<PayForInvoiceResult> {
  if (options.account && options.privateKey) {
    throw new Error("Pass either account or privateKey, not both.");
  }
  if (!options.account && (!options.privateKey || !/^0x[0-9a-fA-F]{64}$/.test(options.privateKey))) {
    throw new Error("privateKey must be a 0x-prefixed 32-byte key.");
  }
  const invoiceId = asBytes32(options.invoiceId);
  const router = asHex(options.router, "router");
  const usdc = asHex(options.usdc, "usdc");
  if (options.amount6 <= 0n) throw new Error("amount6 must be greater than zero.");
  if (options.amount6 > (1n << 64n) - 1n) throw new Error("amount6 must fit in uint64.");
  if (options.lzFeeWei !== undefined && options.lzFeeWei < 0n) throw new Error("lzFeeWei must not be negative.");

  const rpcUrl = options.rpcUrl ?? DEFAULT_ARBITRUM_RPC_URL;
  const account = options.account ?? privateKeyToAccount(options.privateKey as Hex);
  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(rpcUrl) });
  const walletClient: WalletClient = createWalletClient({
    account,
    chain: arbitrumSepolia,
    transport: http(rpcUrl),
  });

  let approved = false;
  const allowance = await publicClient.readContract({
    address: usdc,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [account.address, router],
  });
  if (allowance < options.amount6) {
    const approveHash = await walletClient.writeContract({
      address: usdc,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [router, options.approveMax === false ? options.amount6 : maxUint256],
      chain: arbitrumSepolia,
      account,
    });
    if (options.waitForReceipt !== false) {
      const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
      if (approveReceipt.status !== "success") {
        throw new Error(`USDC approve transaction failed: ${approveHash}`);
      }
    }
    approved = true;
  }

  const hash = await walletClient.writeContract({
    address: router,
    abi: ROUTER_ABI,
    functionName: "pay",
    args: [invoiceId, options.seller, options.amount6],
    ...(options.lzFeeWei !== undefined && options.lzFeeWei > 0n ? { value: options.lzFeeWei } : {}),
    chain: arbitrumSepolia,
    account,
  });
  if (options.waitForReceipt !== false) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`PassportRouter.pay transaction failed: ${hash}`);
    }
  }
  return { txHash: hash, approved, account: account.address };
}
