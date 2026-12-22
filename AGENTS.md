# AGENTS.md — Working agreement for coding agents

This file tells any coding agent how to work in the **Passport 402** repo. Read it fully before you edit code.

## 0. Read order

1. `ARCHITECTURE_ESSENTIALS.md` — short outline, must-know decisions.
2. `PRD.md` — what we build, for whom, acceptance criteria, score moves, timeline.
3. `project_structure.md` — where files go.
4. `ARCHITECTURE.md` — full design. Read the section for the task at hand.
5. `docs/spikes.md`, `docs/evidence.md` — what is already proven on testnet.

If two docs disagree, follow `ARCHITECTURE.md` and tell the human.

## 1. Project in one minute

- **Passport 402** lets an AI agent on Arbitrum pay for a Stellar API with one HTTP 402. The agent pays USDC on Arbitrum. A LayerZero message settles it on Stellar. The seller checks the Stellar contract and serves the response.
- **Flow:** agent → `402` (`PAYMENT-REQUIRED`, x402 v2 shape, scheme `passport`) → `PassportRouter.pay(invoiceId, stellarSeller, amount6)` on Arbitrum Sepolia → LayerZero → `PassportSettlement` on Stellar pays the seller in USDC and records the payment → seller checks `is_paid(invoiceId)` → `200`.
- **Stack:** Solidity + Foundry (Arbitrum Sepolia); Rust + LayerZero OApp crates (Stellar); one Next.js app (dashboard + seller API + receipt + demo agent); `@passport402/sdk` with `passport-fetch`; SQLite; one hosted Node process with a persistent disk.
- **Event:** Stellar Hacks: Full Orbit. **Deadline: Dec 29, 2026, 20:00 UTC.** Today: Dec 21, 2026.
- **Target score:** ~92/100 (Working 27, Innovation 25, Market fit 22, Code 18). Ties go to Working product. Only work in the submission period counts. Claims judges cannot confirm count as not done.
- **Fallback:** if the day-2 gate fails, the human may switch to the already-documented **Autopilot** project. Do not start Autopilot work on your own.

## 2. Golden rules

1. **The Stellar contract decides what is paid.** The seller reads `is_paid(invoiceId)` (and `get_payment`) from Stellar. It never trusts a header, a screenshot or an operator signature. A `PAYMENT-SIGNATURE` proof is only a hint.
2. **The router builds the message.** The agent passes only `(invoiceId, stellarSeller, amount6)`. The agent never chooses the recipient contract, options, peer or message format.
3. **LayerZero peer check is the gate.** On Stellar, only the configured router peer on the configured source EID can reach `__lz_receive`. Do not weaken or bypass the OApp peer check.
4. **Fail closed, atomically.** Any failed check reverts. A failed `lzReceive` leaves the message undelivered and retryable. Never move partial funds.
5. **MVP first.** No stretch code (batching, no-change proxy, CCTP refill, Ethereum Sepolia, gasless permit) until every MVP acceptance criterion passes, `npm run e2e` passes twice, and the hosted demo works.
6. **Testnet only.** Arbitrum Sepolia + Stellar testnet. No mainnet. No real funds.
7. **Be honest.** Never call a mock real. Never claim "any x402 API", "trustless", "audited", "mainnet ready", "non-custodial". Always say: custom `passport` scheme; operator-funded vault and ETH float; owner powers.
8. **Small, verified steps.** One concern per change. Run the smallest check that proves the change works before moving on.
9. **Follow the structure.** Use `project_structure.md`. Ask before a new dependency, folder, service, chain or rail.
10. **No secrets** in git, logs, docs, errors, screenshots or signed transactions. Never print private keys, `DEPLOYER_PRIVATE_KEY`, `STELLAR_DEPLOY_SECRET`, `DEMO_AGENT_PRIVATE_KEY`, `OPERATOR_STELLAR_SECRET`.

## 3. Fixed numbers (do not change without asking)

| Item | Value |
|---|---|
| Arbitrum Sepolia USDC | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (6 dp) |
| Stellar testnet USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (7 dp) |
| LayerZero Stellar testnet | EID `40600`; EndpointV2 from registry (`CALTBA5S6…` known; resolve again) |
| LayerZero Arbitrum Sepolia | EID `40231`; EndpointV2 from registry (`0x6edc…2f10f` known; resolve again) |
| Demo price | `0.25` USDC (`250000` 6dp / `2500000` 7dp) |
| Stellar per-invoice cap | `1` USDC default (`10_000_000`); owner max `10` USDC |
| Vault floor / target | warn `< 5` USDC; target ≥ `10` USDC |
| Router ETH float | fund ≥ `0.005` ETH; warn `< 0.01` ETH |
| Client poll | `2 s`, up to `120 s`; `202` sends `Retry-After: 2` |
| Proof retry window | `15 min`, same invoice + same resource |
| Demo button | one run at a time, 20 s cooldown, `DEMO_DAILY_RUNS=100` |
| Message | fixed packed layout, `version=1`, total `62 + seller_len` bytes |

Pinned versions: Node `22.12+`, `@stellar/stellar-sdk` `17.4.0`, Stellar CLI `30.0.1`, Foundry stable, viem 2.x. The Stellar settlement crate uses the SDK pinned by the LayerZero Stellar crates (docs example `soroban-sdk` 25.1.1). Record the exact version in `docs/spikes.md` and `README.md`. Do not mix SDK majors in one crate.

## 4. Commands (target; create them in Step 1 of the build)

```bash
npm install
npm run resolve-lz           # LayerZero registry -> EIDs + EndpointV2 -> deployments/testnet.json
npm run build:options        # type-3 options hex for Stellar lzReceive
npm run build:evm            # forge build
npm run build:stellar        # cargo build --target wasm32v1-none --release -p passport-settlement
npm run deploy:evm           # PassportRouter on Arbitrum Sepolia
npm run deploy:stellar       # PassportSettlement on Stellar testnet
npm run set-peers            # EVM setPeer + Stellar set_peer
npm run fund                 # ETH float, USDC vault, seller trustline, demo agent funds
npm run gate:pay             # day-2 gate: real 0.25 USDC pay() -> USDC at seller on Stellar
npm run passport-fetch -- <url> # SDK client CLI: 402 -> pay -> 202 poll -> 200
npm run doctor               # health checks; exit 1 on failure (supports --remote <url>)
npm run e2e                  # full testnet flows + evidence + latency/fees
npm run retry-lz -- --invoice <id>
npm run demo                 # local one-command demo (starts the app)
npm run dev                  # web only
npm test                     # vitest + forge test + cargo test
npm run typecheck
npm run build
```

After changes, run only the smallest check that covers them:
- Solidity change → `cd contracts-evm && forge test` (and `forge fmt --check`).
- Rust change → `cd contracts-stellar && cargo test` (and `cargo fmt -p passport-settlement --check`, `cargo clippy --workspace --all-targets -- -D warnings`).
- SDK / middleware / client change → `npx vitest run <file>`.
- Web change → `npm run typecheck` (and `npm run build -w web` when routes change).
- Codec change → golden vector test in Foundry, Rust and TS.
- Deploy / env / full flow → `npm run doctor`, then `npm run e2e` when a flow is complete.

Do not run the full e2e for a typo fix. Do run it before calling the MVP done.

## 5. Build order and gates

| Step | Work | Gate to pass before next step |
|---|---|---|
| 0 | Read docs. Write the spike plan in `docs/spikes.md`. | — |
| 1 | **Day-1 gate spikes S1/S2/S5 (6 h + 4 h).** S1: LayerZero Stellar testnet OApp builds, deploys, receives a message. S2: Arbitrum Sepolia sends with the right options and native fee. | **A real cross-chain message executed on Stellar. Tx hash + LayerZero Scan link in `docs/spikes.md`.** If not by the timebox: 4-hour Axelar GMP check, or **stop and ask the human**. |
| 2 | EVM router + tests; Stellar settlement + tests; golden vector; scripts `deploy:*`, `set-peers`, `fund`; scripted end-to-end. | **HARD GATE end of day 2:** a real `pay()` with 0.25 USDC on Arbitrum leads to USDC at the seller on Stellar, and `is_paid` is true. If not green, stop and ask the human. |
| 3 | SDK (codec, challenge, seller middleware, client, chain readers), invoice DB, `/api/premium/asset-report`, `/api/passport/receipt/[id]`, `passport-fetch`. | CLI completes a paid call to the demo API (`402 → pay → 202 → 200`). |
| 4 | Dashboard, one-button demo, rate limits, hosted deploy. | Hosted URL runs a full flow with no wallet; explorer links work. |
| 5 | Tests (forge, cargo, vitest), CI, `doctor`, `retry-lz`, verified contracts on both explorers. | All tests green in CI; verified links exist. |
| 6 | `e2e` twice; `docs/evidence.md`; cost/latency table; README + `docs/security.md`; hosted smoke test on a clean browser. | Submission checklist in `PRD.md` §12 complete. |
| 7 | Two rehearsals; 90-second video; stretch only if everything is green. | Video done; stretch marked built or not built. |
| 8 | Buffer. Submit early. | Submitted before Dec 29, 20:00 UTC. |

## 6. EVM contract rules (Solidity)

- Open `pay(invoiceId, stellarSeller, amount6)` is permissionless. It moves only `msg.sender`'s USDC.
- Checks before money: not paused, `invoiceId != 0`, `!used[invoiceId]`, `amount6 > 0`, seller length `1..64`. Then set `used[invoiceId] = true` before the external calls.
- Use `SafeERC20`. `nonReentrant` on `pay`. Reverts roll back everything.
- Message: exact packed layout from `ARCHITECTURE.md` §5 / `ARCHITECTURE_ESSENTIALS.md` §4. One encoder; matches the golden vector; big-endian.
- LayerZero send: `EndpointV2.quote` then `EndpointV2.send{value: fee.nativeFee}`; fee from the contract's ETH float; revert `LowGasFloat` with a clear error if short. Refund address = router.
- Owner only: `setPeer`, `setOptions`, `pause`/`unpause`, `withdrawGas`, `withdrawUSDC`. Do not add a path where an agent can set destination, peer or options.
- Custom errors, typed events. **Do not finalize the EndpointV2 struct layout, EIDs or options until spikes S1/S2 are recorded in `docs/spikes.md`.**

## 7. Stellar contract rules (Rust)

- One crate: `contracts-stellar/passport-settlement`. Use the LayerZero OApp macros (`#[lz_contract]`, `#[oapp]`) and implement `LzReceiveInternal`. Do not bypass the OApp's peer check or call `endpoint.clear` yourself.
- `__lz_receive`: decode (reject bad length/version/seller length); require not paused; require invoice new (`AlreadyPaid`); `amount7 = amount6 * 10` checked, within `[min, max_invoice_amount7]`; valid seller `Address`; vault balance ≥ amount7; transfer USDC to seller; store `Payment`; bump `Count`; emit `payment_settled`.
- Order: checks first, then the transfer, then the state write. Use `checked_mul`; no `panic!` for user input — return the error enum where the API allows, else panic with a typed error.
- Owner only: `fund`, `withdraw`, `set_paused`, `set_max_invoice_amount` (bounds `1 .. 10 * 10^7`). Views: `is_paid`, `get_payment`, `vault_balance`, `get_config`.
- Extend TTL on persistent entries where the LayerZero docs do not do it for you.
- Tests: decode golden vector + bad inputs; settle once; second settle fails; cap; low vault; paused; owner auth; non-owner fails. Use OApp test helpers where they exist; otherwise prove peer rejection in spike S1 and note it.

## 8. SDK, seller and client rules (TypeScript)

- Codec: one encoder and one decoder. Golden vector test in TS. Never change one side without the other.
- x402 headers: `PAYMENT-REQUIRED` (server → client) and `PAYMENT-SIGNATURE` (client → server), base64 JSON. Challenge shape per `ARCHITECTURE.md` §7.2. Confirm field names in spike S4.
- Seller `withPassport`:
  - no proof → new invoice (`challenged`) + `402`;
  - unknown proof → new `402`; resource mismatch → `403`;
  - not paid → `202` + `Location` + `Retry-After: 2` (row `proof_received`);
  - paid and seller + amount match → `200` (row `served`); cache payload for 15 min for idempotent retries;
  - paid but seller/amount mismatch → `403`.
  - Always ask the chain (`is_paid`, `get_payment`). Cache a read for at most 1 s.
- Client `passport-fetch`: handle 402, approve USDC once (max), call `pay`, send proof, poll every 2 s up to 120 s, print payload + Arbiscan / LayerZero Scan / Stellar Expert links. `--json` for machines. Timeout → exit 1 with the receipt URL.
- Amounts: `bigint` raw units in logic; decimal strings at API edges. Never use floats for money.
- Demo seller API reports live Horizon testnet data only. If data is missing, say "no data"; never invent numbers.
- Server-only modules (SQLite, demo agent key, operator keys) must never be imported into client components. Keys come from env only.

## 9. Web, demo and hosting rules

- Every page that shows money or the flow says: "Testnet only — Arbitrum Sepolia + Stellar testnet. Test USDC." No wallet is needed for judges.
- Dashboard: health cards (ETH float, vault USDC, agent balances, peers OK, last latencies), "Run paid request" button, pipeline `challenged → paid on Arbitrum → message delivered → settled on Stellar → served` with three explorer links, receipt links.
- `POST /api/demo/run`: lock (one at a time), 20 s cooldown, daily cap `DEMO_DAILY_RUNS`. Uses `DEMO_AGENT_PRIVATE_KEY` (Arbitrum-only, test funds). Never expose the key to the browser.
- Hosting: one Node process with a persistent disk. **Never deploy the SQLite app to a serverless host with an ephemeral filesystem.** `HOSTED_DEMO=1` enables the button.
- Rate limit errors and low-balance states return clear messages ("demo paused: low test funds").

## 10. LayerZero, resets and liquidity rules

- **Always resolve LayerZero addresses from the registry** (`scripts/resolve-lz.ts`). Testnet endpoints have moved before. Record `resolvedAt`. Do not hardcode from memory or from an old README.
- Peers: EVM stores the Stellar contract ID payload (32 bytes from the `C…` StrKey). Stellar `set_peer` stores the 20-byte EVM router address left-padded to 32 bytes. Set peers on both sides and verify via `doctor`.
- **Stellar testnet reset** wipes contracts and may move LayerZero's endpoint. Rebuild: `resolve-lz → build:options → deploy:evm → deploy:stellar → set-peers → fund → doctor → e2e`, then update `deployments/testnet.json`, the host, README links and the video if links died.
- **Vault/float:** the operator must keep the Stellar vault ≥ 10 USDC and the router ETH float ≥ 0.005 ETH. `doctor` checks both. Low vault = message reverts = retry after `fund`.
- If you need testnet USDC on Stellar, use the steps proven in spike S3 (faucet or swap from test XLM). Record the exact recipe in `docs/spikes.md`.
- Never use mainnet keys or mainnet funds, even "for a small test".

## 11. When to stop and ask the human

- S1/S2 (LayerZero message from Arbitrum Sepolia executed on Stellar) fail inside the timebox.
- The day-2 hard gate is not green.
- Any need to change a fixed number, contract interface, message layout, asset, chain, rail, price or cap.
- Any new dependency, external service, API key, faucet that needs a signup, or paid API.
- Any request to go beyond MVP scope, to mainnet, or to real funds.
- A test fails and the only way forward is to weaken an assertion. **Do not skip, weaken, or mock around a failing check.**
- Anything in `ARCHITECTURE.md` is unclear in a way that affects funds, auth, or the trust model.

## 12. Score moves to protect

Keep these in the build; they are why this idea can score ~92:
- Day-1 gate spike (not day 2).
- Hosted dashboard + one-button run; local one-command demo; `doctor`; `retry-lz`.
- $0.25 demo API with live Horizon data + async receipt URL.
- Measured cost and latency table (`docs/cost-latency.md`, README).
- Golden message vector shared by Solidity, Rust and TS; verified contracts; CI; security note.
- Batching is the first stretch; nothing else before it.
- Do not trade Working product points for extra features.

## 13. Recording work

- Append testnet proofs to `docs/evidence.md`: date, flow, Arbitrum tx, LZ GUID/scan link, Stellar tx, latency, fees. Never invent hashes or links.
- Record spike results (commands, versions, addresses, outcome) in `docs/spikes.md`.
- Update `README.md` whenever a claim about "what works" changes.
- Keep `CLAUDE.md` in sync with this file. If you change one, change both.

### Commit structure (so judges can follow the build)

- Commit in small, single-purpose steps. One concern per commit. Do not mix contracts, SDK, scripts, web and docs in one commit unless a change needs them together.
- Subject: `<scope>: <imperative summary>` in 72 characters or less. Use these scopes: `contracts-evm`, `contracts-stellar`, `sdk`, `web`, `scripts`, `deploy`, `docs`, `evidence`, `ci`, `chore`. Example: `sdk: add seller middleware and invoice store`.
- Body (when useful): short bullets for what changed and why, plus the checks run (for example `npm run typecheck`, `npx vitest run`).
- Commit code with its tests and the smallest doc update it needs. Put testnet deployment updates (`deployments/testnet.json`) and `docs/evidence.md` proofs in separate `deploy:` / `evidence:` commits.
- Author is always `abrcrmb <abrcrmb@users.noreply.github.com>` via `git -c user.name="abrcrmb" -c user.email="abrcrmb@users.noreply.github.com" commit`.
- No trailers of any kind: no `Co-Authored-By`, `Signed-off-by`, or `Generated with` lines. No other contributor names.
- Prefer 1–5 files per commit. Split a large feature by layer (codec, chain reads, middleware, client, tests, docs).
- Never rewrite or force-push history that is already on `origin/main`. Add new commits instead.

## 14. Never do

- Never add a second rail (no Axelar in the MVP), a second EVM chain, or mainnet.
- Never add a token, fee token, points, referrals, subscriptions or streaming.
- Never add Postgres, Redis, Docker, queues, cloud functions, or serverless-hosted SQLite.
- Never commit `.env`, keys, `data/`, `node_modules/`, `.next/`, Foundry `out/`/`cache/`, Rust `target/`.
- Never claim "any x402 API works", "trustless", "audited", "mainnet ready", "non-custodial", or a stretch feature that is not proven on testnet.
- Never edit a doc to remove a limitation. Add a note instead.

## 15. Definition of done (MVP)

- `forge test`, `cargo test`, `npm test`, `npm run typecheck`, `npm run build` pass; CI green.
- `scripts/e2e.ts` passes twice in a row: paid call (Arbitrum tx + LZ delivery + Stellar settlement + `200`), duplicate invoice rejected, paid retry idempotent, wrong proof not served; links in `docs/evidence.md`.
- `npm run doctor` passes locally and on the host.
- Hosted demo button runs a full flow and shows three working explorer links.
- README has contract addresses, verified links, 5+ flow links, measured cost/latency table, trust model, honest limits.
- Stretch features are marked "not built" unless they actually work on testnet.
