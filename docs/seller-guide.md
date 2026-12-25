# Seller guide: add a paid endpoint

This guide shows how to put a Stellar API behind a Passport 402 paywall with the included middleware. Testnet only.

**What this is:** a custom `passport` payment scheme in an x402 v2 shaped `402` response. The payer pays test USDC on Arbitrum Sepolia; LayerZero settles the payment on Stellar testnet; the seller checks `is_paid(invoiceId)` on `PassportSettlement` and serves the response.

**What this is not:** it is not any-x402 compatible, not trustless, not audited and not mainnet ready. The vault and ETH float are operator-funded. The seller must run the Next.js app with a SQLite database, or call the SDK middleware from another Node server.

## Two paid endpoints in this repo

| Endpoint | Price | Query | Returns |
|---|---|---|---|
| `GET /api/premium/asset-report` | 0.25 test USDC | `asset=CODE:ISSUER` (optional) | Live Horizon asset report: issuer flags, trustline sample, last payment |
| `GET /api/premium/account-summary` | 0.25 test USDC | `account=G...` (optional; default USDC issuer) | Live Horizon account summary: sequence, flags, balances, signers |

Both routes use the same middleware options except `resource`, `description` and the handler.

## Add a new endpoint

1. Write a data function that returns JSON. `apps/web/lib/horizon.ts` has `getAssetReport` and `getAccountSummary` as examples.
2. Copy one of the route files:
   - `apps/web/app/api/premium/asset-report/route.ts`
   - `apps/web/app/api/premium/account-summary/route.ts`
3. Change the handler, `resource`, `description` and (if needed) `price`.
4. Keep `resource` as the path only (for example `/api/premium/my-report`). The middleware adds the query string, so one invoice covers one exact URL including its query.
5. Run `npm run build` and open the endpoint without payment. You must get HTTP `402` with a `PAYMENT-REQUIRED` header that has one `scheme: "passport"` option.

```ts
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
```

## What happens on a paid request

1. First call: no proof -> `402` with a fresh invoice (`invoiceId` in `extra`) and the payment instructions.
2. Client pays on Arbitrum: `PassportRouter.pay(invoiceId, stellarSeller, 250000)`.
3. Client repeats the call with `PAYMENT-SIGNATURE` (invoice id + Arbitrum tx hash).
4. LayerZero delivers the message to Stellar. While the payment is in flight the seller returns `202` with `Retry-After` and a `Location` receipt link. The proof alone never serves the body.
5. Once `is_paid(invoiceId)` is true on Stellar and the seller and amount match, the seller runs the handler, stores the body in SQLite and returns `200`. The cached body needs the same proof.
6. A wrong proof returns `402`; an unpaid proof returns `202`; a proof for a different URL returns `402`.

## Retries and the second endpoint

If delivery is late, the seller can finish it without a second payment:

- receipt page: **Retry delivery** button -> `POST /api/passport/receipt/<invoiceId>/retry`
- operator view: `/operator` (HTTP Basic, username `operator`, password `OPERATOR_TOKEN`) and `POST /api/operator/retry/<invoiceId>`
- background sweep: retries recent `proof_received` invoices while the server runs
- demo timeout path: `POST /api/demo/run` tries one server retry after a 120 s timeout

Server retry uses the dedicated retry executor (`STELLAR_RETRY_SECRET`), never the owner key, and serves the invoice's own `resource` (including query string), so it works for every paid endpoint, not only `asset-report`. The spend guard (`apps/web/lib/retry-guard.ts`) caps each retry fee (`RETRY_MAX_FEE_XLM`, default 2 XLM), keeps an executor reserve (`RETRY_RESERVE_XLM`, default 5 XLM), and limits daily retries (`RETRY_DAILY_SPEND_XLM` default 5 XLM, `RETRY_DAILY_ATTEMPTS` default 20, reset at 00:00 UTC). The guard fails closed when the key is missing or invalid or the Horizon balance cannot be read. A blocked retry returns reason `budget_limited` and is recorded in the invoice's last retry note.

## Test with curl (no payment)

```bash
BASE=https://passport402.up.railway.app

# 1. 402 challenge with a passport option
curl -sS -D - -o /dev/null "$BASE/api/premium/asset-report" | grep -i '^HTTP/\|^payment-required'

# 2. Second paid endpoint also challenges with 402
curl -sS -D - -o /dev/null "$BASE/api/premium/account-summary?account=GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26" | grep -i '^HTTP/\|^payment-required'

# 3. Operator view is closed without credentials
curl -sS -o /dev/null -w '%{http_code}\n' "$BASE/operator"   # 401
```

To make a real paid call on testnet, use the SDK client:

```bash
npm run passport-fetch -- "https://passport402.up.railway.app/api/premium/account-summary?account=GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26"
```

That needs `DEMO_AGENT_PRIVATE_KEY` (testnet USDC and ETH) and takes about 30-50 s on a normal run. Check the hosted runway first with `npm run preflight`.

## Limits and safety

- **Testnet only.** Test USDC on Arbitrum Sepolia and Stellar testnet. No real funds.
- **Price.** `price` is in USDC; the buyer pays 6 dp on Arbitrum and the seller is paid 7 dp on Stellar from the settlement vault.
- **One URL per invoice.** Query strings are part of the resource. A proof for one URL does not unlock another.
- **Unpaid rows.** The seller store prunes unpaid invoices older than 15 minutes and rate-limits new challenges (60 per 60 s).
- **No refunds.** If delivery fails, the 0.25 USDC stays in the router until the owner delivers the message or calls `withdrawUSDC`.
- **Server secrets.** `STELLAR_RETRY_SECRET` (retry executor, limited XLM, no owner powers) and `OPERATOR_TOKEN` (operator view) stay in server environment variables. Never put them in client code or commits.
- **Operator setup.** Set `OPERATOR_TOKEN` (long random value) in `.env` locally or in the host variables, then redeploy. `/operator` and `/api/operator/retry/<invoiceId>` return `503` when it is unset.
