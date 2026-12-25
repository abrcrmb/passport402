# Judging rehearsal and submission checklist

Event: Stellar Hacks: Full Orbit. Deadline: **2026-12-29 20:00 UTC**. Testnet only.

## Submission status (2026-12-25 12:02 UTC)

| Item | Status | Evidence |
|---|---|---|
| Public repo on `main` | Ready | https://github.com/abrcrmb/passport402 |
| Hosted demo | Ready | https://passport402.up.railway.app |
| Demo video (90 s) | Ready | [`docs/demo.mp4`](demo.mp4) |
| README: addresses, trust model, honest limits, cost table, flow links | Ready | [`README.md`](../README.md) |
| Tests, typecheck, build | Pass | `npm test`: 12 files, 114 tests; `npm run typecheck`; `npm run build` |
| Hosted health | Pass | `npm run doctor -- --remote https://passport402.up.railway.app`: 11 checks, 11 ok, 0 warn, 0 fail |
| Judging runway | Pass | `npm run preflight -- --remote https://passport402.up.railway.app`: 12 checks, 12 ok, 0 warn, 0 fail; 9 funded demo runs possible now |
| Two clean hosted e2e runs in a row | Pass | 2026-12-25 11:59 UTC, invoices `0x7a5aa4c2…` and `0xb377ec91…` (28.4 s and 30.7 s end-to-end) |
| Background retry with nobody on the page | Pass | Two controlled proofs: invoice `0xda7ac73a…` served by the sweep at 11:57:27 UTC, and invoice `0xd99bdee7…` served by the sweep at 12:11:16 UTC; no page or click used |
| Second paid endpoint live | Pass | `GET /api/premium/account-summary` paid and served, invoice `0xc6471464…` |
| Operator view browser smoke test | Pass | Local seeded invoice; busy state, message and refreshed last retry note; [`docs/operator-smoke.png`](operator-smoke.png) |
| Operator auth on the host | Pass | `/operator` without auth returns `401` + `WWW-Authenticate: Basic`; with `operator` + `OPERATOR_TOKEN` returns `200` |
| **Submit the project on the event portal** | **Manual step** | The operator must paste the repo URL, hosted URL and video link in the event submission form before the deadline. This is not automatic. |

## Funded state at 2026-12-25 12:12 UTC

- Router ETH float: `0.057064010` ETH (floor `0.005`, target `0.01`). Covers 8 more demo runs at `0.0064738404` ETH each before the floor.
- Settlement vault: `13.00` USDC (floor `5`, target `10`).
- Demo agent: `11.75` USDC and `0.000282334` ETH.
- Retry executor: `24.9488998` XLM; spend guard ready, 2 of 20 attempts and `4.999` of `5` XLM used today.
- Seller/owner: `2139.5498777` USDC and `8809.1896608` XLM.
- Demo button cap: 3 of 13 runs used today; the cap resets at 00:00 UTC. `npm run e2e` and `passport-fetch` payments do not count against this button cap, but they do spend the balances above.

## Final rehearsal runbook

1. Run the read-only hosted checks:
   ```bash
   npm run doctor -- --remote https://passport402.up.railway.app
   npm run preflight -- --remote https://passport402.up.railway.app
   ```
2. Open https://passport402.up.railway.app. Confirm the health cards (router float, settlement vault, demo agent, peers, retry executor, retry spend guard, background retry).
3. Click **Run a paid request** once. Confirm the three explorer links and the receipt.
4. Open `/operator` with username `operator` and the `OPERATOR_TOKEN` value. Confirm the **Retry safety** panel and the waiting list.
5. Confirm `curl -sS -o /dev/null -w '%{http_code}\n' https://passport402.up.railway.app/operator` returns `401`.
6. If the judge session needs more runs, check the cap and balances with `npm run preflight` first. Top up with `npm run fund` (vault, and ETH float from the agent/deployer) if the runway is low. Do not change the `lzReceive` gas option unless a fee surge requires it.

## If a run is delayed

- Do not pay again. The invoice is single-use on Arbitrum and Stellar.
- Wait for the background sweep (every 60 s, up to 5 attempts per invoice, 45 s spacing, 15 min window). The dashboard and `/operator` show the last sweep and the last retry note.
- A manual **Retry delivery** on the receipt or `/operator` uses the same server retry executor and does not pay on Arbitrum again.
- If the guard shows `budget_limited`, the reason is one of: low executor balance (reserve 5 XLM), daily spend cap (5 XLM), daily attempt cap (20), invalid/missing key, or a Horizon balance read error. Wait for 00:00 UTC or top up the executor.
- Last-resort fallback with the owner key: `npm run retry-lz -- --invoice <invoiceId>`. This needs `STELLAR_DEPLOY_SECRET` and owner XLM.

## Manual submission step

The code, host and docs are ready, but submitting the entry is a manual action on the event portal. Use:

- Repository: https://github.com/abrcrmb/passport402
- Hosted demo: https://passport402.up.railway.app
- Demo video: `docs/demo.mp4` in the repository
- Short description: an AI agent pays test USDC on Arbitrum Sepolia, LayerZero settles the payment on Stellar testnet, and the seller serves the API after `is_paid`. Testnet only, custom `passport` scheme, operator-funded vault and ETH float, owner powers; not audited, not mainnet ready.
