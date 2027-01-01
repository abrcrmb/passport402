"use client";

import { useState } from "react";
import { createPublicClient, createWalletClient, custom, http, parseAbi } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { deployment } from "@/lib/deployment";
import {
  BROWSER_PAYMENT_PRICE_CAP6,
  encodeBrowserProof,
  formatUsdc6,
  parseBrowserChallenge,
} from "@/lib/browser-payment";

const RESOURCE_PATHS = {
  "asset-report": "/api/premium/asset-report",
  "account-summary": "/api/premium/account-summary",
  "latest-ledger": "/api/premium/latest-ledger",
} as const;

type BrowserResource = keyof typeof RESOURCE_PATHS;

const ROUTER_ABI = parseAbi([
  "function pay(bytes32 invoiceId, string stellarSeller, uint64 amount6) payable",
]);
const ERC20_ABI = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

declare global {
  interface Window {
    ethereum?: import("viem").EIP1193Provider;
  }
}

interface WalletResult {
  invoiceId: string;
  baseTx: string;
  payload: unknown;
}

export default function BrowserWalletPay({
  resource,
  disabled = false,
  onPaid,
}: {
  resource: BrowserResource;
  disabled?: boolean;
  onPaid?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WalletResult | null>(null);

  async function payWithWallet() {
    if (busy || disabled) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setMessage("Connect your wallet...");
    try {
      if (typeof window === "undefined" || !window.ethereum) {
        throw new Error("No browser wallet found. Install MetaMask or another EVM wallet.");
      }
      const provider = window.ethereum;
      const wallet = createWalletClient({ chain: arbitrumSepolia, transport: custom(provider) });
      const [address] = await wallet.requestAddresses();
      if (!address) throw new Error("No wallet account was returned.");

      try {
        await wallet.switchChain({ id: arbitrumSepolia.id });
      } catch {
        try {
          await wallet.addChain({ chain: arbitrumSepolia });
          await wallet.switchChain({ id: arbitrumSepolia.id });
        } catch {
          throw new Error("Switch your wallet to Arbitrum Sepolia (chain 421614) and try again.");
        }
      }

      const path = RESOURCE_PATHS[resource];
      setMessage("Reading the 402 challenge...");
      const challengeResponse = await fetch(path, {
        cache: "no-store",
        signal: AbortSignal.timeout(30_000),
      });
      if (challengeResponse.status !== 402) {
        const text = await challengeResponse.text().catch(() => "");
        throw new Error(`Expected a 402 challenge, got HTTP ${challengeResponse.status}${text ? `: ${text.slice(0, 180)}` : ""}.`);
      }
      const header = challengeResponse.headers.get("PAYMENT-REQUIRED");
      if (!header) throw new Error("402 response is missing the PAYMENT-REQUIRED header.");
      const challenge = parseBrowserChallenge(header);
      const expected = deployment.arbitrumSepolia;
      if (challenge.payTo.toLowerCase() !== expected.router.toLowerCase()) {
        throw new Error("Challenge payTo does not match the testnet PassportRouter.");
      }
      if (challenge.asset.toLowerCase() !== expected.usdc.toLowerCase()) {
        throw new Error("Challenge asset is not Arbitrum Sepolia test USDC.");
      }
      if (challenge.seller !== deployment.stellar.seller) {
        throw new Error("Challenge Stellar seller does not match the testnet deployment.");
      }
      if (challenge.amount6 > BROWSER_PAYMENT_PRICE_CAP6) {
        throw new Error(`Challenge price ${formatUsdc6(challenge.amount6)} USDC is above the 0.25 USDC cap.`);
      }

      const publicClient = createPublicClient({
        chain: arbitrumSepolia,
        transport: http("https://sepolia-rollup.arbitrum.io/rpc"),
      });
      const asset = challenge.asset as `0x${string}`;
      const router = challenge.payTo as `0x${string}`;
      const balance = await publicClient.readContract({
        address: asset,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [address],
      });
      if (balance < challenge.amount6) {
        throw new Error(
          `This wallet needs ${formatUsdc6(challenge.amount6)} test USDC on Arbitrum Sepolia and has ${formatUsdc6(balance)}.`,
        );
      }
      const allowance = await publicClient.readContract({
        address: asset,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [address, router],
      });
      if (allowance < challenge.amount6) {
        setMessage(`Approve ${formatUsdc6(challenge.amount6)} test USDC in your wallet...`);
        const approveHash = await wallet.writeContract({
          address: asset,
          abi: ERC20_ABI,
          functionName: "approve",
          args: [router, challenge.amount6],
          account: address,
          chain: arbitrumSepolia,
        });
        const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
        if (approveReceipt.status !== "success") throw new Error("USDC approval transaction failed.");
      }

      setMessage(`Confirm the ${formatUsdc6(challenge.amount6)} test USDC payment in your wallet...`);
      const payHash = await wallet.writeContract({
        address: router,
        abi: ROUTER_ABI,
        functionName: "pay",
        args: [challenge.invoiceId as `0x${string}`, challenge.seller, challenge.amount6],
        account: address,
        chain: arbitrumSepolia,
      });
      const payReceipt = await publicClient.waitForTransactionReceipt({ hash: payHash });
      if (payReceipt.status !== "success") throw new Error("PassportRouter.pay transaction failed.");

      setMessage("Paid on Arbitrum. Waiting for LayerZero delivery and Stellar settlement...");
      const proof = encodeBrowserProof({ invoiceId: challenge.invoiceId, txHash: payHash });
      const deadline = Date.now() + 150_000;
      let response: Response | null = null;
      for (;;) {
        if (Date.now() > deadline) {
          throw new Error(
            `Payment is still pending. Do not pay again. Open /receipt/${challenge.invoiceId} and retry delivery.`,
          );
        }
        response = await fetch(path, {
          headers: { "PAYMENT-SIGNATURE": proof },
          cache: "no-store",
          signal: AbortSignal.timeout(30_000),
        });
        if (response.status === 200 || response.status !== 202) break;
        if (Date.now() > deadline) {
          throw new Error(
            `Payment is still pending. Do not pay again. Open /receipt/${challenge.invoiceId} and retry delivery.`,
          );
        }
        const retryAfter = Number(response.headers.get("retry-after") ?? 2);
        const waitSeconds = Number.isFinite(retryAfter) ? Math.min(10, Math.max(1, retryAfter)) : 2;
        setMessage(`Waiting for Stellar settlement... (invoice ${challenge.invoiceId.slice(0, 10)}…)`);
        await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
      }

      if (response.status !== 200) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `Paid request failed with HTTP ${response.status}.`);
      }
      const payload = (await response.json().catch(() => null)) as unknown;
      setResult({ invoiceId: challenge.invoiceId, baseTx: payHash, payload });
      setMessage("Paid and served.");
      onPaid?.();
    } catch (caught) {
      const text = caught instanceof Error ? caught.message : String(caught);
      setError(text.replace(/\s+/g, " ").trim().slice(0, 300));
      setMessage(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wallet-pay">
      <div className="run-actions">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void payWithWallet()}
          disabled={busy || disabled}
        >
          {busy ? "Browser wallet payment..." : "Pay with browser wallet"}
        </button>
        <span className="run-hint">Needs Arbitrum Sepolia ETH and 0.25 test USDC in your wallet.</span>
      </div>
      {message ? (
        <p className="run-hint" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
      {error ? (
        <div className="run-error" role="alert">
          {error}
        </div>
      ) : null}
      {result ? (
        <div className="run-result" aria-live="polite">
          <h3 className="result-title">Paid and served</h3>
          <p className="result-summary">
            Invoice {result.invoiceId.slice(0, 10)}… settled on Stellar. Receipt records the payment and payload.
          </p>
          <div className="run-links">
            <a className="btn btn-sm btn-primary" href={`/receipt/${result.invoiceId}`}>
              Open receipt
            </a>
            <a
              className="btn btn-sm"
              href={`https://sepolia.arbiscan.io/tx/${result.baseTx}`}
              target="_blank"
              rel="noreferrer"
            >
              Arbiscan
            </a>
            <a
              className="btn btn-sm"
              href={`https://testnet.layerzeroscan.com/tx/${result.baseTx}`}
              target="_blank"
              rel="noreferrer"
            >
              LayerZero Scan
            </a>
          </div>
        </div>
      ) : null}
    </div>
  );
}
