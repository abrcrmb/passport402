/**
 * Standalone example seller (testnet only).
 *
 * Shows `withPassport` in a small Node HTTP server outside the Next.js app,
 * paying for a different API: live Stellar testnet fee stats from Horizon.
 *
 * Usage (local):
 *   EXAMPLE_SELLER_STELLAR_ADDRESS=G... npm run example-seller
 *   npm run passport-fetch -- http://127.0.0.1:3101/api/paid/fee-stats
 *
 * Usage (public host with HTTPS and a persistent disk):
 *   EXAMPLE_SELLER_PUBLIC_URL=https://seller.example
 *   EXAMPLE_SELLER_STELLAR_ADDRESS=G...
 *   EXAMPLE_SELLER_DATA_DIR=/data
 *   EXAMPLE_SELLER_HOST=0.0.0.0
 *   PORT=3101
 *   npm run example-seller
 *
 * The seller's Stellar address needs a testnet USDC trustline to receive
 * payments. No secret key is needed by this server.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { openInvoiceDb, type InvoiceDatabase } from "@passport402/sdk/db";
import { loadDeployment } from "@passport402/sdk/deployment";
import { withPassport } from "@passport402/sdk/seller";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";

const HORIZON = "https://horizon-testnet.stellar.org";
const PATH = "/api/paid/fee-stats";
const PRICE = "0.25";

interface HorizonFeeStats {
  last_ledger?: string;
  last_ledger_base_fee?: string;
  ledger_capacity_usage?: string;
  fee_charged?: {
    min?: string;
    mode?: string;
    p10?: string;
    p20?: string;
    p30?: string;
    p40?: string;
    p50?: string;
    p60?: string;
    p70?: string;
    p80?: string;
    p90?: string;
    p95?: string;
    p99?: string;
    max?: string;
  };
}

export interface FeeStats {
  network: "testnet";
  source: "horizon-testnet.stellar.org";
  fetchedAt: string;
  feeStats: {
    lastLedger: string | null;
    lastLedgerBaseFeeStroops: string | null;
    ledgerCapacityUsage: string | null;
    acceptedFeeStroops: {
      min: string | null;
      mode: string | null;
      median: string | null;
      p90: string | null;
      max: string | null;
    };
  };
}

/** Live Stellar testnet fee stats from Horizon. No mocks, no fallback data. */
async function getFeeStats(): Promise<FeeStats> {
  const response = await fetch(`${HORIZON}/fee_stats`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Horizon fee_stats failed with HTTP ${response.status}.`);
  const data = (await response.json()) as HorizonFeeStats;
  const fees = data.fee_charged ?? {};
  return {
    network: "testnet",
    source: "horizon-testnet.stellar.org",
    fetchedAt: new Date().toISOString(),
    feeStats: {
      lastLedger: data.last_ledger ?? null,
      lastLedgerBaseFeeStroops: data.last_ledger_base_fee ?? null,
      ledgerCapacityUsage: data.ledger_capacity_usage ?? null,
      acceptedFeeStroops: {
        min: fees.min ?? null,
        mode: fees.mode ?? null,
        median: fees.p50 ?? null,
        p90: fees.p90 ?? null,
        max: fees.max ?? null,
      },
    },
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(`${text}\n`);
}

function toWebRequest(req: IncomingMessage, origin: string): Request {
  const url = new URL(req.url ?? "/", origin);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  return new Request(url, { method: req.method ?? "GET", headers });
}

async function sendWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => res.setHeader(name, value));
  res.end(Buffer.from(await response.arrayBuffer()));
}

export interface ExampleSellerOptions {
  port?: number;
  host?: string;
  publicUrl?: string;
  sellerStellarAddress?: string;
  dataDir?: string;
}

export function createExampleSeller(options: ExampleSellerOptions = {}) {
  const deployment = loadDeployment();
  const port = options.port ?? Number(process.env.EXAMPLE_SELLER_PORT || process.env.PORT || 3101);
  const host = options.host ?? process.env.EXAMPLE_SELLER_HOST ?? "127.0.0.1";
  const publicUrl = (options.publicUrl ?? process.env.EXAMPLE_SELLER_PUBLIC_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, "");
  const sellerStellarAddress =
    options.sellerStellarAddress ?? process.env.EXAMPLE_SELLER_STELLAR_ADDRESS ?? deployment.stellar.seller;
  const dataDir = options.dataDir ?? resolve(process.env.EXAMPLE_SELLER_DATA_DIR || "data/example-seller");
  const store: InvoiceDatabase = openInvoiceDb(resolve(dataDir, "passport.db"));
  const chain = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);

  const paid = withPassport(
    async () => ({ status: 200, body: await getFeeStats() }),
    {
      price: PRICE,
      stellarAddress: sellerStellarAddress,
      resource: PATH,
      description: "Live Stellar testnet fee stats from Horizon: base fee, accepted fee percentiles and ledger capacity",
      mimeType: "application/json",
      deployment,
      store,
      chain,
      publicUrl,
    },
  );

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", publicUrl);
      const method = req.method ?? "GET";
      if (method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      if (url.pathname === PATH) {
        await sendWebResponse(res, await paid(toWebRequest(req, publicUrl)));
        return;
      }
      if (url.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "passport402-example-seller",
          network: "testnet",
          endpoint: `${publicUrl}${PATH}`,
          price: `${PRICE} USDC`,
          seller: sellerStellarAddress,
        });
        return;
      }
      if (url.pathname === "/") {
        sendJson(res, 200, {
          service: "passport402 example seller (testnet only)",
          endpoint: `${publicUrl}${PATH}`,
          health: `${publicUrl}/api/health`,
          price: `${PRICE} USDC`,
          seller: sellerStellarAddress,
          payments: ["passport (Arbitrum Sepolia USDC -> LayerZero -> Stellar)", "exact (Stellar testnet USDC)"],
          client: `npm run passport-fetch -- ${publicUrl}${PATH}`,
        });
        return;
      }
      const receiptMatch = /^\/api\/passport\/receipt\/(0x[0-9a-fA-F]{64})$/.exec(url.pathname);
      if (receiptMatch) {
        const invoice = await store.getInvoice(receiptMatch[1]!.toLowerCase());
        if (!invoice) {
          sendJson(res, 404, { error: "Invoice not found" });
          return;
        }
        let payload: unknown = null;
        if (invoice.servedPayload !== null) {
          try {
            payload = JSON.parse(invoice.servedPayload) as unknown;
          } catch {
            payload = invoice.servedPayload;
          }
        }
        sendJson(res, 200, {
          invoiceId: invoice.id,
          status: invoice.status,
          resource: invoice.resource,
          seller: invoice.seller,
          price6: invoice.price6,
          price7: invoice.price7,
          createdAt: invoice.createdAt,
          paidAt: invoice.paidAt,
          servedAt: invoice.servedAt,
          baseTx: invoice.baseTx,
          lzGuid: invoice.lzGuid,
          stellarTx: invoice.stellarTx,
          payload,
        });
        return;
      }
      sendJson(res, 404, { error: "Not found" });
    })().catch((error: unknown) => {
      console.error("example seller error:", error instanceof Error ? error.message : String(error));
      if (!res.headersSent) sendJson(res, 500, { error: "Internal server error" });
      else res.end();
    });
  });

  return { server, port, host, publicUrl, sellerStellarAddress, store };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath && import.meta.url === invokedPath) {
  const { server, port, host, publicUrl, sellerStellarAddress } = createExampleSeller();
  server.listen(port, host, () => {
    console.log(`Passport 402 example seller (testnet only)`);
    console.log(`  Listen: http://${host}:${port}`);
    console.log(`  URL:    ${publicUrl}${PATH}`);
    console.log(`  Seller: ${sellerStellarAddress}`);
    console.log(`  Price:  ${PRICE} USDC`);
    console.log(`  Data:   ${process.env.EXAMPLE_SELLER_DATA_DIR || "data/example-seller"}/passport.db`);
    if (host !== "127.0.0.1" && host !== "localhost" && /^https?:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(publicUrl)) {
      console.warn("  WARNING: set EXAMPLE_SELLER_PUBLIC_URL to the public HTTPS origin so 402 challenges and receipts use the public URL.");
    }
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
