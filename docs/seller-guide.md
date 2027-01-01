# Seller adoption guide: use `withPassport`

Put a Stellar API behind a Passport 402 paywall with one wrapper. Testnet only.

**Status for the hackathon submission:** outreach to independent API sellers is planned. No independent seller has joined, and no unrelated buyer has paid an independent seller. Accensa is a seller example only: it runs in the same Railway workspace as the demo, and its paid calls used project-controlled payers. Do not treat it as independent traction or real revenue. See [seller-outreach.md](seller-outreach.md) for the draft message, onboarding checklist and current status.

**What this is:** `withPassport` returns a `402` in the x402 v2 shape with two `accepts` options: (1) the custom cross-chain `passport` scheme, where the payer pays test USDC on Arbitrum Sepolia, LayerZero settles the payment on Stellar testnet, and the seller checks `is_paid(invoiceId)` on `PassportSettlement`; and (2) the standard Stellar `exact` scheme, where a standard x402 client signs a Stellar USDC transfer authorization, the seller verifies and settles it through the x402 facilitator, and serves after settlement succeeds.

**What this is not:** the cross-chain `passport` option still needs the included client, and neither option is audited or mainnet ready. The vault and ETH float are operator-funded for `passport`; `exact` payments go directly from buyer to seller on Stellar through the facilitator (`https://x402.org/facilitator` on testnet). The seller runs the included Next.js app with SQLite by default (or Postgres when `DATABASE_URL` is set), or imports the SDK middleware in another Node server.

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
4. Run `npm run build`, then call the endpoint without a proof. You must get HTTP `402` with a `PAYMENT-REQUIRED` header whose `accepts` has a `scheme: "passport"` option and a `scheme: "exact"` option (`network: "stellar:testnet"`, `asset` = USDC SAC, `payTo` = seller, `amount` = price in 7 decimals, `extra.areFeesSponsored: true`).
5. To make a real testnet `passport` call, use the SDK client (`npm run passport-fetch -- <url>`). It needs `DEMO_AGENT_PRIVATE_KEY` (testnet USDC and ETH) and takes about 30-50 s. Check the hosted runway first with `npm run preflight`. To make a standard x402 Stellar `exact` call, use `npm run x402-fetch -- <url>` or `npm run x402-wrapped -- <url>` with a funded testnet Stellar account in `X402_CLIENT_SECRET`, or `passport-fetch -- <url> --stellar-key <S...>` (exact is the default when a Stellar key is set; `--passport` forces the cross-chain route); see [Standard x402 Stellar option](#standard-x402-stellar-option).

## `withPassport` options

| Option | Needed | Meaning |
|---|---|---|
| `price` | yes | USDC price as a decimal string, for example `"0.25"`. Buyer pays 6 dp; seller receives 7 dp. |
| `stellarAddress` | yes | Seller Stellar address (`G...`) or contract ID (`C...`) that must match the Stellar payment. |
| `resource` | no | Stable charged path. Defaults to the request pathname; the middleware adds the query string. |
| `description`, `mimeType`, `maxTimeoutSeconds` | no | Shown in the `402` challenge. |
| `deployment`, `chain`, `store` | no | Override the default testnet deployment file, Stellar reader and invoice store (SQLite by default, or Postgres with `DATABASE_URL`). In the app, pass `getDeployment()`, `createStellarReaderFromDeployment(...)` and `getInvoiceDb()`. |
| `publicUrl` | no | Public origin used in the challenge resource URL and receipt links. |
| `unpaidInvoiceTtlSeconds`, `maxNewInvoicesPerWindow`, `invoiceWindowSeconds` | no | Unpaid row cleanup (default 15 min) and new-invoice rate limit (default 60 per 60 s). For the `passport` option only; the standard `exact` flow does not create unpaid rows. |
| `x402Stellar` | no | Offer the standard Stellar `exact` option next to `passport`. Default `true`; set `false` to return only the `passport` option. |
| `x402FacilitatorUrl` | no | Primary facilitator base URL for `exact`; default `X402_FACILITATOR_URL` or `https://x402.org/facilitator`. |
| `x402FallbackFacilitatorUrl` | no | Second compatible facilitator base URL for failover; default `X402_FACILITATOR_FALLBACK_URL`, or disabled when unset. |
| `x402FallbackFacilitatorAuthHeader` | no | Auth header for the fallback facilitator only; default `X402_FACILITATOR_FALLBACK_AUTH_HEADER`, or disabled when unset. Use `Name: Value` or a bare `Authorization` value. |
| `fetchImpl` | no | Injected `fetch` for facilitator calls (tests). Default `globalThis.fetch`. |

## Paid example endpoints in this repo

| Endpoint | Query | Returns live Horizon data |
|---|---|---|
| `GET /api/premium/asset-report` | `asset=CODE:ISSUER` (optional) | Asset issuer flags, trustline sample, last payment |
| `GET /api/premium/account-summary` | `account=G...` (optional) | Account sequence, flags, balances, signers |
| `GET /api/premium/latest-ledger` | none | Latest closed ledger: sequence, hash, close time, base fee, operation counts |

All three cost 0.25 test USDC and use `withPassport`. The route files are in `apps/web/app/api/premium/`.

## Signed seller webhook events

Set `SELLER_WEBHOOK_URL` and `SELLER_WEBHOOK_SECRET` on the seller server to receive JSON events for `invoice.paid`, `invoice.served`, `invoice.failed` and `invoice.retried`. The middleware sends public invoice fields only (never the served payload). Each request includes `x-passport-event`, `x-passport-event-id` and `x-passport-signature`. The signature is `sha256=` followed by the HMAC-SHA256 hex of the raw request body using `SELLER_WEBHOOK_SECRET`. Verify it before you trust the event. Delivery is best effort; the seller still works when the webhook is unset or unreachable.

## Standalone example seller (different API)

[`scripts/example-seller.ts`](../scripts/example-seller.ts) (`npm run example-seller`) shows `withPassport` in a plain Node HTTP server outside the Next.js app. It serves `GET /api/paid/fee-stats` for 0.25 test USDC and returns live Stellar testnet fee stats from Horizon `/fee_stats`. It also has a small `/api/passport/receipt/<invoiceId>` route.

```bash
EXAMPLE_SELLER_STELLAR_ADDRESS=<G... with a testnet USDC trustline> npm run example-seller
# In another shell, with DEMO_AGENT_PRIVATE_KEY in .env.local:
set -a; . ./.env.local; set +a
AGENT_PRIVATE_KEY="$DEMO_AGENT_PRIVATE_KEY" npm run passport-fetch -- http://127.0.0.1:3101/api/paid/fee-stats
```

The server needs only the seller's public Stellar address, not a secret key. The address must be a Stellar testnet account with a USDC trustline. For demo client calls, `DEMO_AGENT_KMS_KEY_ID` can replace `DEMO_AGENT_PRIVATE_KEY`; it uses an AWS KMS `ECC_SECG_P256K1` `SIGN_VERIFY` key and takes precedence over the private-key value. See the README section "Optional AWS KMS signers" for the required key spec, IAM permissions (`kms:GetPublicKey`, `kms:Sign`) and Stellar retry KMS settings.

### Host it publicly (for an outside operator)

The example seller is a normal Node process. It binds to `127.0.0.1` by default; set `EXAMPLE_SELLER_HOST=0.0.0.0` on a public host. It takes its port from `EXAMPLE_SELLER_PORT` or `PORT` (default `3101`). To host it for someone outside this repo, use a public HTTPS host with one persistent process and a persistent disk for the SQLite file:

```bash
npm ci
EXAMPLE_SELLER_PUBLIC_URL=https://seller.example \
EXAMPLE_SELLER_STELLAR_ADDRESS=<G... testnet account with a USDC trustline> \
EXAMPLE_SELLER_DATA_DIR=/data \
EXAMPLE_SELLER_HOST=0.0.0.0 \
PORT=3101 \
npm run example-seller
```

- `EXAMPLE_SELLER_PUBLIC_URL` must be the public HTTPS origin with no trailing slash. The code warns at startup if it is left at the local default while listening on a non-loopback address. If it is wrong, `402` challenges and receipt links point at the wrong URL.
- `EXAMPLE_SELLER_DATA_DIR` must be on a persistent disk (for example `/data`), not an ephemeral filesystem; the invoice store is SQLite.
- Use a separate Stellar testnet seller account for the independent operator. The server holds no Stellar secret.
- Smoke check: `GET https://seller.example/api/health` returns `200` JSON, and `GET https://seller.example/api/paid/fee-stats` returns `402` with both `passport` and `exact` in `PAYMENT-REQUIRED`. Then pay it once with `npm run passport-fetch -- https://seller.example/api/paid/fee-stats` or `npm run x402-fetch -- https://seller.example/api/paid/fee-stats` and record the transaction.
- **Hosted example (live):** Accensa (GitHub org [`accensa`](https://github.com/accensa)) hosts a public copy at https://seller-production-6b4305b9.up.railway.app/api/paid/fee-stats with source at [accensa/passport402-example-seller](https://github.com/accensa/passport402-example-seller). It uses its own Stellar testnet seller account (details below).

### Hosted Accensa example seller (live)

Accensa runs a public copy of the example seller, separate from the Passport 402 repo:

- **Repo:** https://github.com/accensa/passport402-example-seller (main commit `12ae518`; seller code from `fee80e8`, follow-up adds the deploy workflow and README note)
- **Endpoint:** https://seller-production-6b4305b9.up.railway.app/api/paid/fee-stats
- **Health:** https://seller-production-6b4305b9.up.railway.app/api/health
- **Receipt:** `https://seller-production-6b4305b9.up.railway.app/api/passport/receipt/<invoiceId>`
- **Seller account:** `GA5XRIN2RVAV5HUEDJMKNES6JL2ZTESSY3DVYTFCKFTJPUROB4UESTRT` (Stellar testnet, USDC trustline tx `f2c6f0b15df7f07d67e7842a108c59da2a6368070bbd0a14b2698d843e72d178`). The server holds no key; the key is stored only as the encrypted Actions secret `ACCENSA_SELLER_STELLAR_SECRET` in the Accensa repo and is not in git or docs.
- **Hosting:** Railway project `accensa-passport-example-seller`, service `seller`, current deployment `cadedc69…` (`SUCCESS`, created `2026-12-29T05:43:25Z`, built from repo commit `12ae518`), source linked to `accensa/passport402-example-seller` branch `main`, persistent volume at `/data`, env `EXAMPLE_SELLER_HOST=0.0.0.0`, `PORT=3101`, `EXAMPLE_SELLER_PUBLIC_URL=https://seller-production-6b4305b9.up.railway.app`.
- **Push deploy:** repo workflow `.github/workflows/deploy.yml` runs on each push to `main` and calls `railway redeploy --commit <sha>` with the encrypted repo secret `RAILWAY_TOKEN` (project-scoped Railway token). Native Railway push triggers are not enabled: Railway returned `No workspace member has their GitHub account connected with access to this repository` and `Cannot create deployment trigger ... because no one in the project has access to it`. The workflow run for commit `12ae518` (`52458615690`) finished `success`.
- **Volume proof after link:** deployment `cadedc69…` mounted `/data`; receipt `0x35877324…` returned HTTP `200` with the same byte-identical body (sha256 `5dec511b…`) after the linked build (`2221179d…`), the CLI token test (`17ff36a6…`) and the follow-up push deploy. Boot logs for `3ee9e80e…` showed `Data: /data/passport.db`, and the SQLite row also survived the earlier restart.

`GET /api/health` returned `200` with `ok: true`, the public endpoint and seller `GA5X…`. The free `GET /api/paid/fee-stats` returned `402` with `passport` (`eip155:421614`, `250000`, router `0x0fd2d7…`, `extra.stellarSeller` `GA5X…`, `stellarSettlement` `CDKD4VA…`) and `exact` (`stellar:testnet`, `2500000`, `payTo` `GA5X…`, `areFeesSponsored: true`). On 2026-12-28:

- `passport` payment at 09:43:37–09:44:09 UTC (shared demo agent): HTTP `200`, invoice `0x35877324…`, Arb tx `0x30d61e4d…`, LayerZero GUID `0xa0c10b52…` (`DELIVERED / SUCCEEDED`), Stellar tx `87e3fb0c…`, 29 s from invoice creation to served.
- `exact` payment at 09:44:21–09:44:27 UTC (buyer `GAIES…`): HTTP `200`, Stellar tx `5020ae84…`, 6 s, no Arbitrum tx.
- Accensa seller USDC `0 -> 0.50` after the first two calls; a second `exact` payment at 10:17:01 UTC (Stellar tx `f1ee0eba…`, ledger `6485872`, 0.25 USDC) took it to `0.75`.

Limits: the repo and seller key are separate from this project, and the org admin (`wagmiiii`) gave permission to set it up. It runs in a separate Railway project in the same Railway workspace as the demo, and the payers were project-controlled accounts (shared demo agent and owner-2 buyer), not an unrelated third-party customer. Treat it as an external-org seller example, not a fully independent merchant or an unrelated user.

Earlier local check on 2026-12-28 06:14:47–06:15:13 UTC: a separate testnet seller account `GCYB7SXA26QXTQX7CQ4YCIN2Z4BPVCZFCZM7NPO3XN2N7UMWDR74LLAC` (created for this proof, USDC trustline tx `386aa4a3…`) received a real `passport` payment through `withPassport`: invoice `0xda4d794a…`, Arb tx `0x2984c36d…`, Stellar tx `82155bd7…`, HTTP `200` with live fee stats, 26 s from challenge to served, seller USDC `0 -> 0.25`. The server ran locally on `127.0.0.1:3101`; the payer was the shared demo agent. This was a local example, before the Accensa hosted deployment. Details are in [`docs/evidence.md`](evidence.md).

## What a paid request does

### Cross-chain `passport` option

1. First call without a proof returns `402` with a fresh invoice (`invoiceId` in the `PAYMENT-REQUIRED` `passport` option).
2. The client pays 0.25 USDC on Arbitrum Sepolia with `PassportRouter.pay(invoiceId, stellarSeller, 250000)` on the current router (`0xaa39…`).
3. The client repeats the call with `PAYMENT-SIGNATURE` (invoice id and Arbitrum tx hash).
4. LayerZero delivers the payment message to Stellar. While it is in flight, the seller returns `202` with `Retry-After` and a receipt link. A proof alone never serves the body.
5. After Stellar `is_paid(invoiceId)` is true and the seller and amount match, the handler runs, the body is cached in the invoice store for 15 minutes, and the seller returns `200`.
6. A wrong or unknown proof gets a fresh `402`; an unpaid proof gets `202`; a proof for a different URL gets `403`; a proof with the wrong tx hash gets `403`.

### Standard x402 Stellar `exact` option

1. First call returns `402` with the `exact` accept option. The buyer's standard x402 client signs a Soroban USDC transfer to the seller for the 7-decimal price, with fees sponsored.
2. The client repeats the request with `PAYMENT-SIGNATURE` carrying the standard x402 v2 payload (`x402Version: 2`, `accepted`, `payload.transaction`).
3. The seller rejects any mismatch between `accepted` and its own offer. Before using a facilitator it checks `GET /supported` for `exact` on `stellar:testnet` with `areFeesSponsored: true` (healthy result cached for 30 s). It calls `/verify`, then `/settle` on the same provider with `{ x402Version: 2, paymentPayload, paymentRequirements }`. Provider errors (network, timeout, HTTP error, invalid response) fail over to the second facilitator when one is configured; the fallback checks `/supported`, then verifies and settles. A valid `isValid: false` or `success: false` fails closed with a fresh `402` and does not fail over.

   **Facilitator failover and circuit breaker:** the primary defaults to `https://x402.org/facilitator`. Set `X402_FACILITATOR_FALLBACK_URL` (or `x402FallbackFacilitatorUrl`) to a second compatible facilitator to enable failover; if it is unset, failover is off. For example, the OpenZeppelin Channels testnet facilitator at `https://channels.openzeppelin.com/x402/testnet` needs its own API key, which is not added in this build; set `X402_FACILITATOR_FALLBACK_AUTH_HEADER` to send an auth header to the fallback provider only. The header is never logged or shown in status output. Each provider has its own circuit breaker: 2 consecutive provider failures open it for 30 s, then one half-open probe decides whether to close or reopen it. If all providers fail or are in cooldown, `exact` returns `503` with `Retry-After` and no body is served. If a settle call errors after verify, the fallback must verify again before settling; any remaining ambiguity fails closed with `503` so the buyer checks Stellar before paying again. There is no automatic switch from `exact` to `passport`. `/api/health` and the dashboard show each provider's URL, role, circuit state, health, failure count and last error under `x402Facilitator.endpoints`; reading this state does not call any provider and never shows credentials. Failover, health checks and the breaker are covered by mocked tests only; live providers have not been called yet. The cross-chain `passport` option does not call a facilitator and still works if the buyer uses it. Exact payments bypass `PassportSettlement`, so `/verify` cannot show them; the receipt stores the `stellarTx` from the facilitator settlement instead.
4. Only after settle returns `success: true` with a Stellar transaction on `stellar:testnet` does the handler run. The response includes `PAYMENT-RESPONSE` (base64 JSON: `success`, `transaction`, `network`, `payer`). The invoice is stored as `paid`/`served` with `stellarTx` set.
5. These payments settle directly to the seller on Stellar and do not create a `PassportSettlement` payment record, so `/verify` cannot show them. Receipts for `passport` invoices are unchanged.

## Standard x402 Stellar option

Client example (the same flow as `scripts/x402-client.ts`, using the official packages):

```ts
import { x402Client, x402HTTPClient } from "@x402/fetch";
import { createEd25519Signer, getNetworkPassphrase } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const signer = createEd25519Signer(process.env.X402_CLIENT_SECRET!, "stellar:testnet");
const client = new x402Client().register(
  "stellar:*",
  new ExactStellarScheme(signer, { url: "https://soroban-testnet.stellar.org" }),
);
const http = new x402HTTPClient(client);

const first = await fetch(url);                      // 402
const required = http.getPaymentRequiredResponse((name) => first.headers.get(name));
const payload = await client.createPaymentPayload(required);
const headers = http.encodePaymentSignatureHeader(payload);
const paid = await fetch(url, { headers });          // 200 after verify + settle
```

Or from the CLI:

```bash
set -a; . ./.env.local; set +a
X402_CLIENT_SECRET=<funded Stellar testnet secret> npm run x402-fetch -- "https://passport402.up.railway.app/api/premium/asset-report" --json
X402_CLIENT_SECRET=<funded Stellar testnet secret> npm run x402-wrapped -- "https://passport402.up.railway.app/api/premium/asset-report" --json
# Or use the SDK client with the exact option as the default:
npm run passport-fetch -- "https://passport402.up.railway.app/api/premium/latest-ledger" --stellar-key <S...> --json
```

`x402-wrapped` uses only the official `wrapFetchWithPayment` wrapper from `@x402/fetch` with `ExactStellarScheme` from `@x402/stellar` (no custom signing code). `x402-fetch` also prints the base64 `PAYMENT-SIGNATURE` and `PAYMENT-RESPONSE` headers.

The buyer account needs a Stellar testnet USDC trustline and USDC. Live proofs on 2026-12-27 used buyer `GAIES…`: settlement tx `c11fcc7a…` (15:09 UTC, ledger `6472096`), `892a5c8e…` (16:08:20Z, ledger `6472808`), `wrapFetchWithPayment` tx `209d48f8…` (16:08:25Z, ledger `6472809`, 4.703 s client time), and `passport-fetch --stellar-key` tx `32ec46fa…` (16:12:20Z, ledger `6472856`). All returned the live data with `PAYMENT-RESPONSE.success: true` and no Arbitrum transaction. The live challenge and headers are in `docs/x402-live-proof.json`; details are in `docs/evidence.md`.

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
- **Refunds (v2).** If a `passport` delivery fails, the payer can get the USDC back through the owner-only router `refund` function, now behind the 2-of-2 multisig. `npm run refund -- --invoice <id> --tx <arbTxHash>` refuses when Stellar `is_paid` is true or LayerZero Scan reports DELIVERED/SUCCEEDED, then proposes, confirms and executes through the multisig. Refunds return USDC only (not the LayerZero fee) and the invoice stays used. The standard `exact` option has no router refund; it is a direct Stellar payment to the seller.
- **Buyer spend limits are client-side only.** `passport-fetch` checks `--max-price`, `--seller`, `--router` and `--daily-budget` before paying. No contract enforces them; another client or a modified client can ignore them.
- **Secrets stay server-side.** Keep `STELLAR_RETRY_SECRET` and `OPERATOR_TOKEN` in server environment variables. Owner keys (`STELLAR_DEPLOY_SECRET`, `STELLAR_OWNER2_SECRET`, `DEPLOYER_PRIVATE_KEY`, `OWNER2_PRIVATE_KEY`) are only for operator scripts and are not needed by the hosted web server. Both owner keys are needed for v2 owner actions on both chains.
