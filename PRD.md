# Passport 402 — Product Requirements Document (PRD)

**Status:** Draft v1.0 — December 21, 2026
**Event:** Stellar Hacks: Full Orbit (2026 Year in Review Hackathon)
**Submission deadline:** December 29, 2026, 20:00 UTC
**Team:** Solo builder or small team. Docs are written for one builder plus coding agents.

---

## 1. One-line summary

**Passport 402** lets an AI agent on Arbitrum pay for a Stellar API with one HTTP 402. The agent pays USDC on Arbitrum. A LayerZero message triggers the payment on Stellar. The seller checks the Stellar contract and serves the response.

```
Agent on Arbitrum  --402-->  Stellar API seller  --is_paid()-->  Stellar contract
     |  USDC on Arbitrum                                          ^
     v                                                        |  USDC to seller
PassportRouter (Arbitrum Sepolia) --LayerZero message--> PassportSettlement (Stellar)
```

**MVP scope note:** the seller installs the Passport seller middleware (one wrapper). Wrapping existing Stellar x402 APIs with no seller change is a stretch. See §4.2.

---

## 2. Why this product

### 2.1 Problem

x402 turns HTTP 402 into a payment step for API calls. It is built for agents. But on Stellar, x402 payment needs a Stellar wallet and USDC on Stellar (Soroban auth-entry signing). Most agents and most agent USDC live on EVM chains such as Arbitrum.

The result:
- **Stellar API sellers** can only sell to agents that already hold Stellar USDC.
- **Agents on Arbitrum or Ethereum** cannot buy from Stellar sellers without a second wallet, a bridge, and manual steps.
- Stellar's x402 sellers miss the largest agent market. EVM agents miss Stellar's fast, cheap settlement.

### 2.2 The 2026 features that make it possible now

| Feature | What it gives Passport 402 |
|---|---|
| LayerZero V2 on Stellar (testnet EID 40600) | A verified cross-chain message from Arbitrum Sepolia to a Stellar contract. The Stellar contract checks the sender peer before it moves money. |
| x402 v2 HTTP transport (402, `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`) | A standard machine-readable challenge and payment proof over HTTP. |
| Stellar testnet USDC (SEP-41) | The settlement asset on Stellar. |
| Arbitrum Sepolia USDC (Circle test USDC) | The payment asset for agents on Arbitrum. |
| Axelar GMP on Stellar (live, not used in the MVP) | Fallback rail only if LayerZero fails the day-1 spike. |

### 2.3 Why this idea and not the others (scan context)

We scanned all 648 submissions in the hackathon data by keyword and read the strongest matches.

| Candidate idea | Why it was dropped |
|---|---|
| Tap — one contract, many "W" deposit addresses | Taken and far ahead: **Cubby** (73 commits, mainnet USDC, tested), plus builds 8 and 48, **MuxPay**, **MuxPort**, **BellGate**, **MuxSweep**, **Docus**, **MuxFlow**. |
| PQ Safe — post-quantum smart account | Taken: **Cubby**, **Detent**, **ClearMux**, **QuantumVault**, **Strongroom**, **Lifeboat**, **STEQ**, **Qrypton** and more. |
| Agent Mandate — spending policy for AI agents | Saturated: 138 keyword hits, **OrbitGuard** and many others. |
| Pulse — prediction market | Strong rivals with live apps and tests: **Callboard**, **Verdict**, **Sunnyfi**, **TriadGuard**. |
| Fleet — upgrade many contracts in one transaction | Direct rivals: **Fleet** (mg-mg-mg) and **FleetSafe** (Terrakin99); plus **UpgradeProof** and **Proofgate**. |
| Meter Desk — per-token billing over MPP | Saturated: 30+ entries (**Trickle**, **Sip**, **ToPayXLM**, **TokenOrbit**, **MeterTab**) plus Stellar's own MPP demo. |
| Ladder — borrow against tokenized funds | Taken: **rUSD**, **Overdose**, **Nostro**, **Navline**, **Afterhours**, **TideMark**, **Haircut**. |
| Blind Payroll — private salaries | Taken: **Stubseal**, **XRayVault**, **NeonZK**, **VEIL-30**. |
| **Passport 402 — cross-chain x402 settlement** | **Chosen.** **0 of 648 entries use LayerZero or Axelar.** All 9 cross-chain entries use Circle CCTP or generic bridging. |

---

## 3. Who it is for

### 3.1 Primary users

1. **Stellar API sellers** (x402 sellers). They have a paid endpoint on Stellar and want more paying agents. They do not want to run an EVM contract, hold ETH, or manage a bridge.
2. **AI agent developers on Arbitrum or Ethereum.** Their agent has USDC and ETH on Arbitrum. It wants a Stellar API. It has no Stellar wallet.
3. **Agent platforms and wallets** that want to add "pay Stellar APIs" as one dependency (`passport-fetch`).

### 3.2 Jobs to be done

- Seller: "Let agents on Arbitrum buy my API and pay me in USDC on Stellar."
- Seller: "Give me payment proof I can check on-chain, not a screenshot."
- Agent builder: "My agent on Arbitrum should buy a Stellar API without a Stellar wallet or a bridge step."
- Agent builder: "Keep the 402 flow. Do not teach my agent a new payment protocol."

### 3.3 Not for (yet)

- Calls under about $0.01. Cross-chain cost and delay do not fit micro-payments in the MVP (see §8.4).
- Sellers who use the official Stellar x402 facilitator and will not add middleware. That is the stretch proxy (§4.2, S-stretch).

---

## 4. Product scope

### 4.1 MVP — must ship (the judged product)

| # | Feature | Notes |
|---|---|---|
| F1 | **Arbitrum Sepolia router** (`PassportRouter.sol`) | One function agents call: `pay(invoiceId, stellarSeller, amount6)`. Pulls USDC from the agent, marks the invoice used, sends a LayerZero message to Stellar, pays the LayerZero fee from an ETH float. |
| F2 | **Stellar settlement** (`PassportSettlement`) | A LayerZero OApp. Accepts messages only from the router peer. Checks the invoice is new, the amount is within the cap, and the vault balance covers it. Transfers Stellar test USDC to the seller. Records the payment. Emits an event. |
| F3 | **Seller middleware** (`@passport402/seller`) | `withPassport(handler, { price, stellarAddress })`. One line wraps an API route. Sends a real x402 v2 `402` with a `PAYMENT-REQUIRED` header using the `passport` scheme. Checks `is_paid(invoiceId)` on Stellar before it serves. |
| F4 | **`passport-fetch` client** | CLI and TS function. Reads the 402, pays on Arbitrum Sepolia (approve USDC once + `pay`), sends the `PAYMENT-SIGNATURE` proof, polls the `202` receipt, prints the `200` payload and the three explorer links. Optional buyer spend limits check max price, allowed seller/router and a daily UTC budget before paying. |
| F5 | **Demo paid API + receipt page** | One higher-ticket JSON endpoint: `GET /api/premium/asset-report` for 0.25 USDC. Returns a Stellar asset report built from live testnet Horizon data (issuer flags, trustlines). Async receipt: `GET /api/passport/receipt/<invoiceId>`. |
| F6 | **Dashboard + one-button demo** | One page. System health cards. A "Run paid request" button: a server-side demo agent runs the full flow with a pre-funded Arbitrum Sepolia wallet. Live invoice pipeline: `challenged → paid on Arbitrum → message delivered → settled on Stellar → served`, with Arbiscan, LayerZero Scan and Stellar Expert links. Works with no wallet. |
| F7 | **Hosted demo** | The dashboard + seller API run at a public URL on one Node process with a persistent disk (for example Railway or Fly.io). Judges click one button and see a real cross-chain payment. |
| F8 | **Scripts** | `resolve-lz`, `build-options`, `deploy-evm`, `deploy-stellar`, `set-peers`, `fund`, `doctor`, `e2e`, `retry-lz`, `demo`. |
| F9 | **Tests** | Foundry tests (router), Rust tests (settlement), vitest (middleware + client + codec). One shared golden message vector used by Solidity and Rust. CI runs all tests. |
| F10 | **Proof docs** | README, security note, measured cost + latency table, evidence file with 5+ real flows and explorer links, honest limits, roadmap. |

### 4.2 Stretch — only after every MVP item is green

| # | Feature | Notes |
|---|---|---|
| ST1 | **Batching** | One payment covers N requests (for example, 10 API calls in one message). Cuts cost and delay per call. The answer to "what about small calls?". |
| ST2 | **No-change seller proxy** | A proxy URL that lets an agent pay for an existing official Stellar x402 API without seller changes. Uses the Stellar x402 client and facilitator. |
| ST3 | **CCTP refill** | Script that moves accumulated Arbitrum Sepolia USDC to Stellar by Circle CCTP to refill the vault. |
| ST4 | **Ethereum Sepolia** | Second EVM source chain. Config only. |
| ST5 | **Gasless payment** | Agent signs a permit (EIP-2612) and the operator submits `pay`, so the agent needs only USDC. |

**Rule:** do not start ST1–ST5 until all MVP acceptance criteria pass, `npm run e2e` passes twice, and the hosted demo works.

### 4.3 Non-goals (do not build)

- Mainnet, real funds, real audits.
- Two rails. LayerZero only. Axelar is a fallback decision, not a second implementation.
- A second EVM chain in the MVP. Arbitrum Sepolia only.
- Stock EVM x402 clients. Our scheme is `passport`; agents use `passport-fetch`.
- Streaming responses. JSON only.
- Subscriptions, sessions, credit balances, refunds UI.
- A mobile app, a browser extension, or a Stellar wallet connection for the buyer.
- Any token, fee token, points or airdrop.
- Order books, swaps, lending, prediction markets, privacy or post-quantum features.
- Automatic refunds. An unsettled payment stays in the router's USDC balance; the operator can refund by hand from that balance (owner withdraw). Say so in the README.

---

## 5. User flows

### 5.1 Seller setup (one time)
1. Seller adds `withPassport` to a route and sets `price: 0.25` (USDC) and `stellarAddress` (their Stellar account with a testnet USDC trustline).
2. Seller deploys nothing. The operator's router and settlement contract serve all sellers.

### 5.2 Paid call (happy path)
1. Agent calls `GET /api/premium/asset-report?code=XLM` (or uses `passport-fetch <url>`).
2. Seller returns `402` with header `PAYMENT-REQUIRED` (base64 JSON): scheme `passport`, network `eip155:421614`, `amount: "250000"` (6 decimals), asset = Arbitrum Sepolia USDC, `payTo` = PassportRouter, `extra.invoiceId`, `extra.stellarSeller`, `extra.stellarSettlement`, `extra.stellarAmount` (7 decimals). The seller saves an invoice row (price, resource, seller).
3. Agent approves USDC (once) and calls `router.pay(invoiceId, stellarSeller, 250000)`. This pulls 0.25 USDC, marks the invoice used, and sends a LayerZero message using the router's ETH float.
4. LayerZero delivers the message. The Stellar settlement contract checks the peer, the payload, the amount cap, the vault balance and invoice freshness, then transfers 0.25 USDC (7 decimals: 2,500,000) to the seller's Stellar address and emits `payment_settled`.
5. Agent sends `PAYMENT-SIGNATURE` (base64 JSON with `invoiceId` and Arbitrum tx hash). Seller checks its invoice and calls `is_paid(invoiceId)` on Stellar. If paid, seller returns `200` with the JSON payload. If not yet, `202 Accepted` with a `Location` receipt URL and `Retry-After: 2`.
6. `passport-fetch` polls every 2 s (up to 120 s), then prints the payload and the links: Arbiscan tx, LayerZero Scan, Stellar Expert tx.

### 5.3 Paid call (failure paths)
- **Bad proof / wrong seller / wrong amount:** the seller trusts only the Stellar contract view. A proof that does not match the seller's invoice gets `402` again (new invoice) or `403` for a mismatched resource.
- **Message takes long:** client keeps polling; `202 pending` is normal for 10–90 s.
- **Stellar execution fails (for example, low vault):** `lzReceive` reverts and the message stays undelivered. Operator tops up the vault (`fund` script) and calls `retry-lz`. The invoice becomes paid. No double charge.
- **Duplicate payment for the same invoice:** the router rejects `invoiceId` already used. No second message, no second Stellar payment.
- **Agent pays after the API is unreachable:** the invoice is still paid to the seller's Stellar address. The seller's middleware serves it from the receipt URL when it is back. The buyer paid a named seller for a named resource; that is the same risk as any x402 payment.

### 5.4 Judge runs the hosted demo
1. Open the dashboard URL.
2. Click **Run paid request**. A server-side demo agent (pre-funded with Arbitrum Sepolia USDC + ETH) runs steps 1–6 against the demo seller API.
3. The page shows the pipeline move through `challenged → paid on Arbitrum → message delivered → settled on Stellar → served`, with live explorer links and the returned JSON.
4. Click a past invoice to open its receipt page.

Rate limit: one demo run per 20 seconds, and a daily budget cap (`DEMO_DAILY_RUNS`, default 100). The demo agent holds test funds only.

---

## 6. Functional requirements and acceptance criteria

| ID | Requirement | Acceptance criteria |
|---|---|---|
| R1 | Router receives USDC | `pay` pulls exactly `amount6` USDC (6 decimals) from `msg.sender`. Rejects zero amount, empty seller, seller longer than 64 bytes, paused router, used invoice. |
| R2 | Invoice single-use on Arbitrum | A second `pay` with the same `invoiceId` reverts. No new message is sent. |
| R3 | LayerZero message sent | `pay` sends one message to Stellar EID with the fixed binary payload (§6.1) using options from config and paying the fee from the router's ETH float. Reverts with a clear error if the float is too low. |
| R4 | Stellar accepts only the peer | `lzReceive` rejects messages that are not from the configured source EID and EVM router bytes32. Test: wrong peer rejected, wrong EID rejected. |
| R5 | Stellar settles once | First valid message: USDC transferred to `seller` (7 decimals = `amount6 * 10`), payment stored, `payment_settled` emitted. Second message with the same invoice: reverts (`AlreadyPaid`). |
| R6 | Caps and vault | `amount7 > 0` and `<= max_invoice_amount7` (default 1 USDC). Vault balance must cover the amount, else revert (`InsufficientVault`). `is_paid` and `get_payment` views match stored data. |
| R7 | Operator functions | Stellar owner can `fund`, `withdraw`, `set_paused`, `set_max_invoice_amount`. EVM owner can `set_peer`, `set_options`, `set_stellar_eid`, `pause`, `fund_gas` (payable), `withdraw_gas`, `withdraw_usdc`. Non-owner calls fail. |
| R8 | Seller middleware: 402 | A request without proof gets `402` with base64 `PAYMENT-REQUIRED` that passes an x402 v2 shape check. Body includes a readable summary and the receipt link. Invoice row saved. |
| R9 | Seller middleware: proof | With `PAYMENT-SIGNATURE`: `202` + `Location` while unpaid; `200` + JSON when `is_paid(invoiceId)` is true and seller + amount match the invoice; `403` if the resource does not match; `402` with a new invoice if the proof is unknown. |
| R10 | Client | `passport-fetch <url>` handles 402 → pay → proof → polls → prints 200 JSON. Works with a normal Arbitrum Sepolia agent key. `--json` prints a machine-readable result. Exit code 1 on timeout with the receipt link. Optional buyer spend limits (`--max-price`, `--seller`, `--router`, `--daily-budget`) reject a challenge before paying. |
| R11 | Receipt | `GET /api/passport/receipt/<invoiceId>` returns JSON `{status, invoiceId, amount, baseTx, stellarTx, lzScan, payload?}`. Public, no auth. |
| R12 | Demo API value | `/api/premium/asset-report` returns a JSON report from live Horizon testnet data (asset exists or not, issuer flags, trustline count sample, last payment time) with a timestamp and source. No fake numbers. |
| R13 | Dashboard | Shows health (ETH float, vault USDC, agent balances, peer config, last 10 latencies). Pipeline with three explorer links per invoice. Button works from a browser with no wallet. Read-only invoice links work without JS state. |
| R14 | `doctor` | Checks: LZ registry resolved (EIDs + endpoints), peers set on both sides, router USDC/ETH float, vault USDC ≥ 10, agent USDC + ETH, RPC reachable, DB writable, x402 self-test passes. Exit 1 on any failure. |
| R15 | One-command demo | `npm run demo` starts the app + demo agent and prints the URL. On the hosted demo, no command is needed. |
| R16 | Retry | `scripts/retry-lz.ts --invoice <id>` checks the LayerZero Scan status and re-drives delivery for a failed message. Documented in the README. |
| R17 | Honest docs | README lists: what is real, test-only facts, fee + latency table, trust model, stretch not built, contract addresses, 5+ flow links, video. |

### 6.1 Message format (fixed, cross-language)

Big-endian, packed, no ABI.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 1 | `version` | `1` |
| 1 | 32 | `invoice_id` | 32 random bytes from the seller |
| 33 | 1 | `seller_len` | 1..64 |
| 34 | `seller_len` | `seller` | UTF-8 StrKey (`G…` seller account, or `C…`) |
| 34 + seller_len | 8 | `amount6` | USDC 6-decimal amount, `u64` |
| 42 + seller_len | 20 | `payer` | EVM address of the agent |

- Total length = `62 + seller_len`. Reject any other length.
- Stellar converts `amount6` to `amount7 = amount6 * 10`. Reject overflow.
- One shared golden vector lives in `packages/sdk/src/codec.golden.json` and is tested in Foundry and Rust.

---

## 7. Fixed numbers and addresses

| Item | Value |
|---|---|
| EVM chain | Arbitrum Sepolia (chain id `421614`). LayerZero EID from the registry (expected `40231`; resolve, do not guess). |
| Arbitrum Sepolia USDC | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (6 decimals) |
| LayerZero Stellar testnet | EID `40600`; EndpointV2 resolved from the registry (known: `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV`; re-resolve, it moved once). |
| Stellar testnet USDC (x402 default) | SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`; issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`; 7 decimals. |
| Demo price | `0.25` USDC (`250000` in 6-dec, `2500000` in 7-dec) |
| Max invoice (Stellar) | `1` USDC default (`10_000_000`); owner can raise to `10` USDC max |
| Vault target / floor | ≥ `10` USDC; warn below `5` USDC |
| Router ETH float | ≥ `0.005` ETH on Arbitrum Sepolia; warn below `0.01` ETH |
| Client poll | every `2 s`, up to `120 s`; `Retry-After: 2` on 202 |
| Proof reuse window | `15 min` for the same paid invoice and same resource (safe retries) |
| Invoice ID / GUID | 32 random bytes (`invoiceId`); LayerZero GUID returned in the receipt |
| Stellar SDK for the settlement crate | Pinned by LayerZero Stellar crates (docs example: `soroban-sdk` 25.1.1). Record the exact version in `README.md`. |
| Off-chain runtime | Node `22.12+`, `@stellar/stellar-sdk` `17.4.0`, Stellar CLI `30.0.1`, Foundry stable, viem 2.x |

---

## 8. Score target and score moves

Scoring: Working product 30, Innovation 25, Market fit 25, Code quality 20. Ties go to higher Working product. Only work done in the submission period counts. Claims judges cannot confirm count as not done.

| Criterion | Target | How Passport 402 earns it |
|---|---|---|
| Working product (30) | 27 | LayerZero "hello" gate on **day 1** (not day 2). Hosted dashboard with a one-button run. One-command local demo. `doctor`. Retry script. Real testnet proofs. |
| Innovation (25) | 25 | Zero of 648 entries use LayerZero or Axelar. First cross-chain settlement into Stellar x402. Peer-verified message, on-chain invoice, seller verifies on Stellar. |
| Market fit (25) | 22 | Clear buyers: Stellar API sellers + Arbitrum agent builders. Higher-ticket demo ($0.25 report), async receipt, measured cost/latency table, roadmap (batching, Arbitrum mainnet, no-change proxy). Honest cap: cross-chain cost and delay limit tiny calls. |
| Code quality (20) | 18–19 | Golden message vector shared by Solidity and Rust. Rule tests on both contracts. Verified contract source on both explorers. CI. Security note. Typed SDK. |
| **Total** | **~92** | Initial estimate was 84–87. Floor if the MVP works: ~86. |

### 8.1 Score moves built into the plan

| Move | Where in the docs |
|---|---|
| Day-1 gate spike (not day 2) | PRD §11, ARCHITECTURE §16, AGENTS §5 |
| Hosted dashboard + one-button run | F6, F7, R13 |
| One-command local demo + `doctor` + `retry-lz` | F8, R14, R15, R16 |
| Higher-ticket demo API ($0.25) + async receipt | F5, R11, R12 |
| Measured cost + latency table | ARCHITECTURE §15, README |
| Batching as first stretch | ST1, PRD §4.2 |
| Golden vectors + verified builds + CI | F9, R17, ARCHITECTURE §13 |
| Security note (trust model) | ARCHITECTURE §10, docs/security.md |

### 8.2 Claims we must NOT make

- Do not say "any Stellar x402 API works". MVP: sellers that add the Passport middleware. No-change proxy is stretch, not built unless it works.
- Do not say "trustless". Say: "peer-verified cross-chain message; operator-funded USDC vault on Stellar and ETH float on Arbitrum."
- Do not say "audited", "mainnet ready", "production", "non-custodial".
- Do not hide the operator's role: the operator funds the Stellar vault, pays LayerZero fees from an ETH float, and collects Arbitrum Sepolia USDC. Owner can pause and change config.
- Do not hide latency (10–90 s) or the per-call cost. Show the measured table.
- Do not use "Axelar" as a claim unless the fallback rail is actually built and works.

---

## 9. Success metrics (for the demo)

- A judge clicks one button on the hosted page and sees a full payment in under ~2 minutes, with three working explorer links.
- `passport-fetch` works from a fresh clone in one command.
- Five or more successful end-to-end flows are in `docs/evidence.md`, with Arbiscan, LayerZero Scan and Stellar Expert links.
- Duplicate invoice, wrong peer, low vault and unpaid poll all behave correctly in tests and in the demo.
- `forge test`, `cargo test` and `npm test` pass in CI.
- `npm run doctor` passes locally and on the host.
- Submission has public repo, README, verified contract links, tx hashes, honest limits.

---

## 10. Risks and mitigations

| Risk | Level | Mitigation |
|---|---|---|
| LayerZero Stellar OApp does not build/run quickly (crates pin SDK 25; testnet moved once) | **High** | **Day-1 gate (S1/S2), 6-hour timebox.** If it fails: 4-hour Axelar GMP check, or stop and ask the human. Do not spend day 3+ on a broken rail. |
| Delivery latency or failed `lzReceive` | Medium | Client polling + 202 receipt; `retry-lz`; `doctor`; top-up vault. |
| ETH float or USDC faucet shortage on Arbitrum Sepolia | Medium | `doctor` checks; `fund` script; small demo price; daily run cap. |
| Stellar testnet reset wipes contracts / LayerZero redeploy | Medium | `resolve-lz` + `deploy-*` + `set-peers` + `fund` scripts are idempotent; `doctor` before submission; evidence re-recorded after reset. |
| Stuck funds when the message fails | Medium | Message retryable; invoice single-use on Arbitrum; operator refund from router balance documented. |
| Scope creep (batching, proxy, CCTP, second chain) | High | Stretch gate: only after all MVP criteria + `e2e` twice + hosted demo. |
| Time (8 days) | High | Hard gate at end of day 2; stop and ask the human if the gate fails. |
| Judges cannot run it | Medium | Hosted button + one-command local + `doctor` + no wallet needed. |

---

## 11. Timeline (Dec 21–29, 2026)

| Day | Date | Work | Exit check |
|---|---|---|---|
| 1 | Dec 21 | **Gate spikes S1/S2/S5:** LayerZero "hello" from Arbitrum Sepolia executed on a Stellar testnet OApp; resolve registry; fund Arbitrum keys. | **A real cross-chain message executed on Stellar. Tx hash + LayerZero Scan link.** If not: use hours 13–16 for the Axelar check or stop. |
| 2 | Dec 22 | Finish the gate if needed. EVM router with USDC + message; Stellar settlement with USDC transfer; scripted happy path. | **HARD GATE end of day 2.** End-to-end script pays 0.25 USDC from Arbitrum and seller gets USDC on Stellar. Else stop and ask the human. |
| 3 | Dec 23 | Seller middleware (402, proof, 202/200, receipt), invoice DB, `passport-fetch`. | CLI completes a paid call to the demo API. |
| 4 | Dec 24 | Demo API (asset report), dashboard, one-button demo, hosted deploy. | Hosted URL runs a full flow with no wallet. |
| 5 | Dec 25 | Tests: Foundry, Rust, vitest, golden vector; `doctor`, `retry-lz`; CI; verify contracts on both explorers. | All tests green; verified links exist. |
| 6 | Dec 26 | `e2e` twice; `docs/evidence.md`; cost/latency table; README + security note; hosted smoke test on a clean browser. | Submission checklist complete. |
| 7 | Dec 27 | Two rehearsals; 90-second video; stretch only if everything is green. | Video done; stretch marked built or not built. |
| 8 | Dec 28–29 | Buffer; final rehearsal; submit early (deadline 20:00 UTC Dec 29). | Submitted. |

---

## 12. Submission checklist

- [x] Public repo with full source and an MIT license.
- [x] README: what, who, how to run, env names (no secrets), one command, hosted link, contract addresses, 5+ flow links, honest limits, cost/latency table, trust model, demo video link.
- [x] Arbitrum Sepolia router verified on Sourcify (exact match); the peer, gas option and deploy tx are in README and `docs/evidence.md`.
- [ ] Stellar WASM source-verified (`stellar contract verify`): not done. Stellar CLI 25.1.0 and 30.1.0 have no `verify` command (checked 2026-12-24). The fetched deployed WASM is 55,273 bytes, sha256 `550f9dac…63e6`; this limit is stated in README and `docs/security.md`.
- [x] `npm run doctor` passes (local 11 checks on 2026-12-22; remote 8 checks on 2026-12-24).
- [x] 90-second video: `docs/demo.mp4` (neo-brutalist, silent with on-screen captions, refreshed 2026-12-26; values from the 2026-12-25 dashboard selector run and live paid endpoint calls) covers the dashboard **Paid endpoint** selector and all three paid endpoints, hosted dashboard flow, `passport-fetch` CLI, duplicate invoice rejection and free explorer links.
- [x] Stretch features marked "built" only with testnet proof; otherwise "not built".
- [x] No secrets, no private keys, no `.env` in the repo (`git ls-files` has only `.env.example`).
- [ ] Submitted on DoraHacks before December 29, 2026, 20:00 UTC. (not yet submitted)

---

## 13. Glossary

- **x402:** an HTTP payment standard. The server answers `402 Payment Required`; the client pays and repeats the request.
- **x402 v2 transport:** HTTP 402 plus a base64 `PAYMENT-REQUIRED` header (challenge) and a `PAYMENT-SIGNATURE` header (proof).
- **Scheme `passport`:** our custom x402 scheme. The challenge names the Passport router on Arbitrum Sepolia and an invoice. Standard EVM x402 clients do not know it; `passport-fetch` does.
- **Invoice:** a 32-byte random ID for one paid call. Single-use on Arbitrum, single-use on Stellar.
- **PassportRouter:** the Solidity contract on Arbitrum Sepolia. Takes the agent's USDC, marks the invoice used, sends one LayerZero message.
- **PassportSettlement:** the Soroban contract on Stellar. Verifies the LayerZero message from the router, pays the seller from its USDC vault, records the payment.
- **Vault:** the USDC balance inside PassportSettlement. The operator prefunds it.
- **ETH float:** ETH held by the router to pay LayerZero fees, so agents pay only USDC.
- **Peer:** the trusted contract on the other chain. LayerZero puts the EVM router's 32-byte address in the Stellar OApp; only messages from it are accepted.
- **GUID:** LayerZero's unique ID for one message. Used on LayerZero Scan and in receipts.
- **Operator:** whoever runs the demo, funds the vault and the ETH float, and owns the contracts on testnet. A testnet key.
- **No-change proxy:** a stretch feature. A relay that lets agents pay existing official Stellar x402 APIs without seller changes.
- **CCTP:** Circle's USDC bridge. A stretch script could use it to refill the Stellar vault.
