# API reference

Base URL for the hosted testnet demo:
`https://passport402.up.railway.app`

The full OpenAPI schema is in [`openapi.yaml`](openapi.yaml). Receipt fields are
described in [`receipt-schema.md`](receipt-schema.md).

All payments are **testnet only** with test USDC.

## Payment options

A paid endpoint returns `402` with a `PAYMENT-REQUIRED` header. The header holds
base64url JSON in the x402 v2 shape. `accepts` has two options:

- `scheme: "exact"`: standard x402 on `stellar:testnet`. The buyer signs a
  Soroban USDC transfer to the seller. The seller verifies and settles it through
  the x402 facilitator and returns `PAYMENT-RESPONSE`.
- `scheme: "passport"`: 0.25 USDC on `eip155:421614` to `PassportRouter`
  (`0xaa39…`). A LayerZero message settles the payment on Stellar in
  `PassportSettlement` (`CDKD4VA…`). The buyer retries with `PAYMENT-SIGNATURE`
  (invoice id and Arbitrum tx hash). The reply is `202` while delivery is in
  flight and `200` after settlement.

A `200` paid response is cached for 15 minutes and needs a matching payment
proof. Errors fail closed with `402` or `503`.

## Paid endpoints

Each call costs 0.25 test USDC.

| Method | Path | Description |
|---|---|---|
| GET | `/api/premium/asset-report` | Live Stellar testnet asset report from Horizon |
| GET | `/api/premium/account-summary` | Live account summary for a Stellar testnet account |
| GET | `/api/premium/latest-ledger` | Latest closed Stellar testnet ledger |

## Public endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/api/passport/receipt/{invoiceId}` | Receipt JSON for an invoice: status, Base tx, LayerZero GUID, Stellar tx, explorer links, payload and payment path |
| GET | `/api/passport/receipt-key` | Public key that verifies signed receipts. Answers `503` when receipt signing is not configured |
| GET | `/api/health` | Host health: deployment, peers, balances, retry guard, facilitator status and background sweep status |
| GET | `/api/dashboard/state?resource=...` | Read-only dashboard state used by the web page |

## Browser and demo endpoints

| Method | Path | Access |
|---|---|---|
| POST | `/api/demo/run` | Runs one hosted demo payment from the server demo agent. Same-origin only, one run at a time, with a cooldown and daily limits. Body is limited to 4 KB |
| POST | `/api/passport/receipt/{invoiceId}/retry` | Retries LayerZero delivery for one invoice. Same-origin only, bounded by the retry spend guard |

## Operator endpoints

These require HTTP Basic auth with username `operator` and password
`OPERATOR_TOKEN`.

| Method | Path | Description |
|---|---|---|
| GET | `/operator` | Operator page: `proof_received` invoices, retry guard, background sweep and retry notes |
| POST | `/api/operator/retry/{invoiceId}` | Retry delivery for one invoice |
| POST | `/api/operator/missed-fill/test` | Send one missed-fill test alert from the testnet deployment |

## Pages

`/`, `/dashboard`, `/verify`, `/receipt/{invoiceId}` and `/operator` are HTML
pages. `/verify` and `/receipt/{invoiceId}` need no login or wallet.

## Local run

```bash
npm ci
cp .env.example .env
npm run dev
```

The API is then at `http://localhost:3000`. `npm run doctor` checks local state
and `npm run doctor -- --remote https://passport402.up.railway.app` checks the
hosted demo.
