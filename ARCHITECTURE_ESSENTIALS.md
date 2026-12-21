# Passport 402 — Architecture Essentials (short outline)

> Read this first. Full detail lives in `ARCHITECTURE.md`. If this file and `ARCHITECTURE.md` disagree, `ARCHITECTURE.md` wins; tell the human.

## 1. What we build

- **Passport 402:** an agent on Arbitrum pays USDC for a Stellar x402 API with one HTTP 402. A LayerZero message settles it on Stellar.
- **Flow:** agent → `402` → `PassportRouter.pay()` on Arbitrum Sepolia → LayerZero → `PassportSettlement` on Stellar pays the seller → seller checks `is_paid()` → `200`.
- **For:** Stellar API sellers, Arbitrum/EVM agent builders.
- **MVP:** Arbitrum Sepolia router + Stellar settlement (LayerZero OApp) + seller middleware + `passport-fetch` + demo paid API + dashboard with one-button run + hosted demo. Testnet only.
- **Deadline:** Dec 29, 2026, 20:00 UTC. Today: Dec 21, 2026.
- **Target score:** ~92/100 (Working 27, Innovation 25, Market fit 22, Code 18).

## 2. Non-negotiable decisions

- **One rail:** LayerZero V2. **One EVM chain:** Arbitrum Sepolia. **One Stellar contract.** **One EVM contract.**
- **One pair/asset:** USDC. Arbitrum Sepolia USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (6 dp); Stellar testnet USDC SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (7 dp).
- **LayerZero testnet:** Stellar EID `40600`, EndpointV2 from registry (`CALTBA5S6…` known, resolve again). Arbitrum Sepolia EID `40231`; EndpointV2 from registry (`0x6edc…2f10f` known; resolve again). **Always run `resolve-lz`; never trust stale constants.**
- **Settlement decides.** Seller reads `is_paid(invoiceId)` on Stellar. A header proof is only a hint.
- **Message is built by the router.** Agent passes only `(invoiceId, stellarSeller, amount6)`. Peer check on Stellar blocks forgeries.
- **Fail closed.** Reverts are atomic. A failed `lzReceive` is retryable (`retry-lz`).
- **x402:** real v2 HTTP shape (`PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE`, base64 JSON) with **custom scheme `passport`**, network `eip155:421614`. Client is `passport-fetch`. No stock EVM x402 client support.
- **Stretch only after MVP is green:** batching, no-change seller proxy, CCTP refill, Ethereum Sepolia, gasless permit.

## 3. Contracts

**EVM `PassportRouter.sol` (Arbitrum Sepolia)**
- Open: `pay(invoiceId, stellarSeller, amount6)` — marks used, pulls USDC, encodes message, sends via `EndpointV2.send` with fee from ETH float.
- Views: `quotePay`, `used`, `ethFloat`, `usdcCollected`.
- Owner: `setPeer`, `setOptions`, `pause`/`unpause`, `fundGas` (payable), `withdrawGas`, `withdrawUSDC`.
- Event: `InvoicePaid(invoiceId, payer, stellarSeller, amount6, guid)`.

**Stellar `PassportSettlement` (LayerZero OApp)**
- OApp macros handle executor auth, peer check, `endpoint.clear()`. Our code is `__lz_receive`.
- Checks: not paused, invoice not paid, `amount7 = amount6 * 10` within `[1, max_invoice_amount7]`, valid seller address, vault balance ≥ amount7. Then `usdc.transfer(seller, amount7)`, store `Payment`, emit `payment_settled`.
- Views: `is_paid(invoiceId)`, `get_payment(invoiceId)`, `vault_balance()`, `get_config()`.
- Owner: `fund`, `withdraw`, `set_paused`, `set_max_invoice_amount` (max 10 USDC).
- SDK for this crate is pinned by LayerZero crates (docs example `soroban-sdk` 25.1.1). One crate only; do not mix SDK majors. Record the exact version.

## 4. Message format (codec, big-endian, packed)

```
[0]      u8        version = 1
[1..33]  [u8;32]   invoice_id
[33]     u8        seller_len (1..=64)
[34..]   bytes     seller (UTF-8 StrKey G... or C...)
[+0..8]  u64 BE    amount6 (USDC 6 decimals)
[+8..28] [u8;20]   payer (EVM address)
```
- Total length = `62 + seller_len`. Reject anything else.
- `packages/sdk/src/codec.golden.json` is the shared golden vector. Foundry + Rust both test it.

## 5. Fixed numbers

| Rule | Value |
|---|---|
| Demo price | `0.25` USDC (`250000` 6dp / `2500000` 7dp) |
| Stellar per-invoice cap | `1` USDC default (`10_000_000` 7dp); owner max `10` USDC |
| Vault floor / target | warn < `5` USDC; target ≥ `10` USDC |
| Router ETH float | warn < `0.01` ETH; fund ≥ `0.005` ETH |
| Client poll | 2 s, up to 120 s; `202` has `Retry-After: 2` |
| Proof retry window | 15 min, same invoice + same resource |
| Demo button limits | one run at a time; 20 s cooldown; `DEMO_DAILY_RUNS=100` |
| Invoice ID / GUID | 32 random bytes / LayerZero GUID |

## 6. Seller and client rules

- `withPassport(handler, { price, stellarAddress })`.
- No proof → new invoice + `402` with `PAYMENT-REQUIRED` (x402 v2 shape, `accepts[0].scheme = "passport"`, amount 6dp, payTo = router, `extra` = invoiceId, stellarSeller, stellarSettlement, stellarAsset, stellarAmount 7dp).
- With proof: unknown → new `402`; resource mismatch → `403`; paid + seller/amount match → `200`; unpaid → `202` + `Location` receipt.
- `is_paid` decides. Cache the read for at most 1 s.
- `passport-fetch`: 402 → approve USDC once → `pay()` → send proof → poll 202 → print 200 + 3 links. `--json` for machines.

## 7. Off-chain

- One Next.js app: `/`, `/dashboard`, `/receipt/[id]`, `/api/premium/asset-report` (0.25 USDC), `/api/passport/receipt/[id]`, `/api/dashboard/state`, `/api/demo/run`, `/api/health`.
- SQLite `data/passport.db`: `invoices`, `demo_runs`, `kv`. Amounts as decimal strings.
- Hosted demo on **one Node process with a persistent disk** (not serverless). Demo agent key lives only in host env; testnet funds only.
- Addresses in `deployments/testnet.json` (no secrets). Env secrets only in `.env` (gitignored).

## 8. Commands (target)

```
npm run resolve-lz     npm run build:options   npm run deploy:evm
npm run deploy:stellar npm run set-peers        npm run fund
npm run doctor         npm run e2e              npm run demo
npm run retry-lz -- --invoice <id>
npm test               npm run typecheck         npm run build
```

## 9. Spikes and gates

- **Day 1 (first 6 h):** S1 + S2. A real LayerZero "hello" message from Arbitrum Sepolia executed on a Stellar testnet OApp. Tx hash + LayerZero Scan link in `docs/spikes.md`.
- **If S1/S2 fail by the timebox:** 4-hour Axelar GMP check, or **stop and switch to Autopilot (human decision)**.
- **HARD GATE end of day 2:** a real 0.25 USDC `pay()` on Arbitrum results in USDC at the seller's Stellar address, seller returns `200`.
- **Stretch gate:** all MVP criteria + `e2e` twice + hosted demo works.

## 10. Score moves (keep them in the build)

- Day-1 gate spike (not day 2).
- Hosted dashboard with one-button run; one-command local demo; `doctor`; `retry-lz`.
- Higher-ticket demo API ($0.25, live Horizon data) + async receipt.
- Measured cost + latency table; security note; golden-vector tests; verified contracts; CI.
- Batching = first stretch.

## 11. Never do

- Never let the seller trust a header instead of `is_paid`.
- Never let the agent set the recipient contract, options, peer or message format.
- Never make the router send to an arbitrary EID/peer/options (owner-only config).
- Never add a second rail or chain to the MVP. Never add mainnet or real funds.
- Never use a serverless host with ephemeral disk for the SQLite app.
- Never commit keys / `.env`; never log secrets or signed txs.
- Never skip, weaken or mock around a failing check.
- Never claim "any x402 API", "trustless", "audited", "mainnet ready", "non-custodial".
- Never claim stretch features built without testnet proof.

## 12. Definition of done (MVP)

- `forge test`, `cargo test`, `npm test`, `npm run typecheck`, `npm run build` pass; CI green.
- `scripts/e2e.ts` passes twice: paid call, duplicate invoice rejected, paid retry idempotent, wrong proof not served; links in `docs/evidence.md`.
- `npm run doctor` passes locally and on the host.
- Hosted demo button runs a full flow; `/dashboard` shows the three explorer links.
- README has contract addresses, verified links, 5+ flow links, measured cost/latency table, trust model, honest limits.
