# Seller adoption guide: use `withPassport`

Put a Stellar API behind a Passport 402 paywall with one wrapper. Testnet only.

**What this is:** a custom `passport` payment scheme in an x402 v2 shaped `402` response. The payer pays test USDC on Arbitrum Sepolia; LayerZero settles the payment on Stellar testnet; the seller checks `is_paid(invoiceId)` on `PassportSettlement` and serves the response.

**What this is not:** it is not any-x402 compatible, not trustless, not audited and not mainnet ready. The vault and ETH float are operator-funded. The seller runs the included Next.js app with SQLite, or imports the SDK middleware in another Node server.

## Quick start

1. Write a data function that returns JSON. See `getAssetReport`, `getAccountSummary` and `getLatestLedger` in `apps/web/lib/horizon.ts`.
2. Wrap your handler with `withPassport` and export it as a route:

```ts
import { withPassport } from "@passport402/sdk/seller";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";
import { getInvoiceDb } from "@/lib/db";
import { getDeployment } from "@/lib/chain";
import { publicUrl } from "@/lib/env";

const deployment = getDeployment();
const chain = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);

const handler = withPassport(
  async (request) => {
    const id = new URL(request.url).searchParams.get("id");
    return { status: 200, body: await getMyReport(id) };
  },
  {
    price: "0.25",
    stellarAddress: deployment.stellar.seller,
    resource: "/api/premium/my-report",
    description: "What this endpoint returns",
    mimeType: "application/json",
    deployment,
    store: getInvoiceDb(),
    chain,
    publicUrl: publicUrl() || undefined,
  },
);

export async function GET(request: Request): Promise<Response> {
  return handler(request);
}
```

3. Keep `resource` as the path only (for example `/api/premium/my-report`). The middleware adds the query string, so one invoice covers one exact URL including its query.
4. Run `npm run build`, then call the endpoint without a proof. You must get HTTP `402` with a `PAYMENT-REQUIRED` header that has one `scheme: "passport"` option.
5. To make a real testnet call, use the SDK client (`npm run passport-fetch -- <url>`). It needs `DEMO_AGENT_PRIVATE_KEY` (testnet USDC and ETH) and takes about 30-50 s. Check the hosted runway first with `npm run preflight`.

## `withPassport` options

| Option | Needed | Meaning |
|---|---|---|
| `price` | yes | USDC price as a decimal string, for example `"0.25"`. Buyer pays 6 dp; seller receives 7 dp. |
| `stellarAddress` | yes | Seller Stellar address (`G...`) or contract ID (`C...`) that must match the Stellar payment. |
| `resource` | no | Stable charged path. Defaults to the request pathname; the middleware adds the query string. |
| `description`, `mimeType`, `maxTimeoutSeconds` | no | Shown in the `402` challenge. |
| `deployment`, `chain`, `store` | no | Override the default testnet deployment file, Stellar reader and SQLite invoice store. In the app, pass `getDeployment()`, `createStellarReaderFromDeployment(...)` and `getInvoiceDb()`. |
| `publicUrl` | no | Public origin used in the challenge resource URL and receipt links. |
| `unpaidInvoiceTtlSeconds`, `maxNewInvoicesPerWindow`, `invoiceWindowSeconds` | no | Unpaid row cleanup (default 15 min) and new-invoice rate limit (default 60 per 60 s). |

## Paid example endpoints in this repo

| Endpoint | Query | Returns live Horizon data |
|---|---|---|
| `GET /api/premium/asset-report` | `asset=CODE:ISSUER` (optional) | Asset issuer flags, trustline sample, last payment |
| `GET /api/premium/account-summary` | `account=G...` (optional) | Account sequence, flags, balances, signers |
| `GET /api/premium/latest-ledger` | none | Latest closed ledger: sequence, hash, close time, base fee, operation counts |

All three cost 0.25 test USDC and use `withPassport`. The route files are in `apps/web/app/api/premium/`.

## What a paid request does

1. First call without a proof returns `402` with a fresh invoice (`invoiceId` in the `PAYMENT-REQUIRED` header).
2. The client pays 0.25 USDC on Arbitrum Sepolia with `PassportRouter.pay(invoiceId, stellarSeller, 250000)`.
3. The client repeats the call with `PAYMENT-SIGNATURE` (invoice id and Arbitrum tx hash).
4. LayerZero delivers the payment message to Stellar. While it is in flight, the seller returns `202` with `Retry-After` and a receipt link. A proof alone never serves the body.
5. After Stellar `is_paid(invoiceId)` is true and the seller and amount match, the handler runs, the body is cached in SQLite for 15 minutes, and the seller returns `200`.
6. A wrong or unknown proof gets a fresh `402`; an unpaid proof gets `202`; a proof for a different URL gets `403`; a proof with the wrong tx hash gets `403`.

## Try it without paying

```bash
BASE=https://passport402.up.railway.app

# Each paid endpoint returns 402 with a passport option
curl -sS -D - -o /dev/null "$BASE/api/premium/asset-report" | grep -i '^HTTP/\|^payment-required'
curl -sS -D - -o /dev/null "$BASE/api/premium/account-summary?account=GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26" | grep -i '^HTTP/\|^payment-required'
curl -sS -D - -o /dev/null "$BASE/api/premium/latest-ledger" | grep -i '^HTTP/\|^payment-required'

# Operator view is closed without credentials
curl -sS -o /dev/null -w '%{http_code}\n' "$BASE/operator"   # 401
```

Paid call example (needs `DEMO_AGENT_PRIVATE_KEY`):

```bash
npm run passport-fetch -- "https://passport402.up.railway.app/api/premium/latest-ledger"
```

## Late delivery and limits

- **Late delivery:** do not pay again. Use the receipt **Retry delivery** button, the `/operator` view (HTTP Basic, user `operator`, password `OPERATOR_TOKEN`), or let the background sweep finish a recent `proof_received` invoice. Retries use the dedicated executor (`STELLAR_RETRY_SECRET`), never the owner key, and are capped by the retry spend guard. Details are in [`README.md`](../README.md#recover-a-stuck-layerzero-message).
- **Testnet only.** Test USDC, no real funds, no audit, not mainnet ready.
- **One URL per invoice.** Query strings are part of the resource.
- **Unpaid rows** are pruned after 15 minutes; new invoices are limited to 60 per 60 seconds.
- **No refunds.** If delivery fails, the funds stay in the router until the owner delivers the message or calls `withdrawUSDC`.
- **Secrets stay server-side.** Keep `STELLAR_RETRY_SECRET` and `OPERATOR_TOKEN` in server environment variables.
