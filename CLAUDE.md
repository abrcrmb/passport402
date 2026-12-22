# CLAUDE.md — Agent instructions (Claude Code)

> This file mirrors `AGENTS.md`. Keep both in sync. If they differ, `AGENTS.md` is the source of truth.
> Read `ARCHITECTURE_ESSENTIALS.md` first, then use this file while working.

## Project

**Passport 402** lets an AI agent on Arbitrum pay for a Stellar API with one HTTP 402. The agent pays USDC on Arbitrum. A LayerZero message settles it on Stellar. The seller checks the Stellar contract and serves the response.
For Stellar API sellers and Arbitrum/EVM agent builders.
Event: **Stellar Hacks: Full Orbit**. **Deadline: Dec 29, 2026, 20:00 UTC.** Today: Dec 21, 2026.
Target score: ~92/100 (Working 27, Innovation 25, Market fit 22, Code 18). Ties go to Working product. Only work in the submission period counts. Unverifiable claims count as not done.
**Fallback:** if the day-2 gate fails, the human may switch to the documented **Autopilot** project. Do not switch on your own.

## Read before editing

1. `ARCHITECTURE_ESSENTIALS.md` (short outline)
2. `PRD.md` (scope, acceptance criteria, score moves, timeline)
3. `project_structure.md` (where files go)
4. `ARCHITECTURE.md` (section for your task)
5. `docs/spikes.md`, `docs/evidence.md` (what is already proven on testnet)

## Architecture in five lines

- **Arbitrum Sepolia:** `PassportRouter.sol`. `pay(invoiceId, stellarSeller, amount6)` marks the invoice used, pulls USDC, sends one LayerZero message, pays the fee from its ETH float.
- **LayerZero V2:** peer-verified delivery from Arbitrum Sepolia to a Stellar OApp. Resolve EIDs/endpoints from the registry; never trust stale constants.
- **Stellar testnet:** `PassportSettlement` (LayerZero OApp). Only the router peer reaches `__lz_receive`. It pays the seller in Stellar USDC from its vault, stores the payment, emits `payment_settled`.
- **Seller:** `withPassport(handler, { price, stellarAddress })`. `402` with x402 v2 headers, scheme `passport`; serves only after `is_paid(invoiceId)` is true and seller + amount match. Client: `passport-fetch`.
- **One Next.js app** (dashboard + one-button demo + seller API + receipt) + SQLite + `@passport402/sdk`. Hosted on one Node process with a persistent disk. Stretch only after MVP: batching, no-change proxy, CCTP refill, Ethereum Sepolia, gasless permit.

## Commands (create these in build step 1)

```bash
npm run resolve-lz      npm run build:options   npm run deploy:evm
npm run deploy:stellar  npm run set-peers       npm run fund
npm run gate:pay        # day-2 gate: 0.25 USDC pay() -> USDC at seller on Stellar
npm run passport-fetch -- <url> # SDK client CLI: 402 -> pay -> 202 poll -> 200
npm run doctor          npm run e2e             npm run demo
npm run retry-lz -- --invoice <id>
npm test                npm run typecheck        npm run build
```

Run the smallest check that covers a change. Solidity → `cd contracts-evm && forge test`. Rust → `cd contracts-stellar && cargo test`, `cargo fmt -p passport-settlement --check`, `cargo clippy --workspace --all-targets -- -D warnings`. SDK/middleware/client → `npx vitest run <file>`. Web → `npm run typecheck` (and `npm run build -w web` for routes). Codec change → golden vector test in Foundry, Rust and TS. Run `npm run e2e` only when a flow is complete and before calling the MVP done.

## Hard rules

1. **The Stellar contract decides what is paid.** Seller reads `is_paid(invoiceId)` + `get_payment`. A header proof is only a hint.
2. **The router builds the message.** The agent passes only `(invoiceId, stellarSeller, amount6)`. Never let the agent set recipient, options, peer or message format.
3. **Peer check is the gate.** Only the configured router peer on the configured source EID reaches `__lz_receive`. Do not bypass the OApp check.
4. **Fail closed, atomically.** Reverts leave no partial state. A failed `lzReceive` is retryable.
5. **MVP first.** No stretch code until all MVP criteria pass, `e2e` passes twice, and the hosted demo works.
6. **Testnet only.** No mainnet, no real funds. Testnet keys live only in `.env` (gitignored).
7. **Be honest.** No mock called real. No "any x402 API", "trustless", "audited", "mainnet ready", "non-custodial". Always say: custom `passport` scheme; operator-funded vault and ETH float; owner powers.
8. **No secrets** in git, docs, logs or errors. Never print `DEPLOYER_PRIVATE_KEY`, `STELLAR_DEPLOY_SECRET`, `DEMO_AGENT_PRIVATE_KEY`, `OPERATOR_STELLAR_SECRET`, signed txs.
9. **Follow `project_structure.md`.** Ask before a new dependency, folder, service, chain or rail.
10. **Do not weaken, skip, or mock around a failing check.** Fix the cause or ask.

## Fixed numbers

- Arbitrum Sepolia USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (6 dp). Stellar testnet USDC SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (7 dp).
- LayerZero Stellar testnet EID `40600`; EndpointV2 from registry (`CALTBA5S6…` known; resolve again). Arbitrum Sepolia EID `40231`; EndpointV2 from registry (`0x6edc…2f10f` known; resolve again).
- Demo price `0.25` USDC (`250000` / `2500000`). Per-invoice cap `1` USDC default (`10_000_000`), owner max `10` USDC.
- Vault: warn `< 5` USDC, target ≥ `10` USDC. Router ETH float: fund ≥ `0.005` ETH, warn `< 0.01` ETH.
- Client polls every `2 s`, up to `120 s`; `202` sends `Retry-After: 2`. Proof retry window `15 min` (same invoice + resource).
- Demo button: one at a time, 20 s cooldown, `DEMO_DAILY_RUNS=100`.
- Message layout: version u8, invoice_id 32, seller_len u8, seller bytes (1..64), amount6 u64 BE, payer 20 bytes. Total `62 + seller_len`.
- Versions: Node `22.12+`, `@stellar/stellar-sdk` `17.4.0`, Stellar CLI `30.0.1`, Foundry stable, viem 2.x. Stellar crate SDK is pinned by LayerZero crates (docs example `soroban-sdk` 25.1.1); record the exact version; do not mix SDK majors.

## EVM contract rules (Solidity)

- `pay(invoiceId, stellarSeller, amount6)` is permissionless and moves only `msg.sender`'s USDC.
- Checks first: not paused, `invoiceId != 0`, `!used[invoiceId]`, `amount6 > 0`, seller length `1..64`. Set `used[invoiceId] = true` before external calls. `SafeERC20`, `nonReentrant`.
- One encoder, exact packed layout, big-endian, matches the golden vector.
- `EndpointV2.quote` then `EndpointV2.send{value: fee.nativeFee}`; fee from the ETH float; revert `LowGasFloat` if short; refund address = router.
- Owner only: `setPeer`, `setOptions`, `pause`/`unpause`, `withdrawGas`, `withdrawUSDC`.
- **Do not finalize the EndpointV2 struct fields, EIDs or options until spikes S1/S2 are recorded in `docs/spikes.md`.**

## Stellar contract rules (Rust)

- One crate: `contracts-stellar/passport-settlement`. Use LayerZero OApp macros + `LzReceiveInternal`. Do not bypass peer check or call `endpoint.clear` yourself.
- `__lz_receive`: decode (reject bad version/length/seller); not paused; invoice new (`AlreadyPaid`); `amount7 = amount6 * 10` checked, within `[min, max_invoice_amount7]`; valid seller address; vault ≥ amount7; transfer USDC to seller; store `Payment`; `Count += 1`; emit `payment_settled`.
- Checks first, then transfer, then state. `checked_mul`; no `panic!` for user input where an error enum fits.
- Owner: `fund`, `withdraw`, `set_paused`, `set_max_invoice_amount` (1 .. `10 * 10^7`). Views: `is_paid`, `get_payment`, `vault_balance`, `get_config`.
- Extend TTL where LayerZero macros do not. Tests: golden vector, bad inputs, settle once, second settle fails, cap, low vault, paused, owner auth.

## SDK / seller / client rules

- One encoder, one decoder; golden vector test in TS. Never change one side alone.
- Headers: `PAYMENT-REQUIRED` (server), `PAYMENT-SIGNATURE` (client), base64 JSON. Challenge shape: `ARCHITECTURE.md` §7.2. Confirm field names in spike S4.
- Seller: no proof → new invoice + `402`; unknown proof → new `402`; resource mismatch → `403`; unpaid → `202` + `Location` + `Retry-After: 2`; paid + seller/amount match → `200` (15 min idempotent cache); paid but mismatch → `403`. Cache `is_paid` reads ≤ 1 s.
- Client: 402 → approve USDC once (max) → `pay` → proof → poll → print payload + 3 explorer links. `--json` supported. Timeout → exit 1 with receipt URL.
- `bigint` raw units in logic; decimal strings at edges; no floats for money.
- Demo API uses live Horizon testnet data only. Missing data = "no data".
- Server-only modules (SQLite, demo agent, keys) never imported into client components.

## Web / demo / hosting rules

- Every money or flow screen says: "Testnet only — Arbitrum Sepolia + Stellar testnet. Test USDC." No wallet needed for judges.
- Dashboard: health cards, "Run paid request", pipeline `challenged → paid on Arbitrum → message delivered → settled on Stellar → served` with Arbiscan / LayerZero Scan / Stellar Expert links, receipt links.
- `POST /api/demo/run`: lock, 20 s cooldown, daily cap. Uses `DEMO_AGENT_PRIVATE_KEY` (Arbitrum-only, test funds). Never expose the key.
- Hosting: one Node process with a persistent disk. **No serverless host with ephemeral disk.** `HOSTED_DEMO=1` enables the button.
- Clear messages for rate limits and low demo funds ("demo paused: low test funds").

## LayerZero / resets / liquidity rules

- Always `resolve-lz` from the registry; write `resolvedAt`. Testnet endpoints have moved before.
- Peers: EVM stores the Stellar contract ID payload (32 bytes from `C…` StrKey); Stellar `set_peer` stores the 20-byte router address left-padded to 32 bytes. Both sides set; `doctor` verifies.
- After a Stellar reset: `resolve-lz → build:options → deploy:evm → deploy:stellar → set-peers → fund → doctor → e2e`; update deployments, host, README links, video.
- Keep vault ≥ 10 USDC and ETH float ≥ 0.005 ETH. Low vault = message reverts = `fund` then `retry-lz`.
- Stellar testnet USDC recipe comes from spike S3; record it in `docs/spikes.md`.
- Never use mainnet keys or funds.

## Build order (with gates)

0. Read docs; write the spike plan.
1. **Day-1 gate spikes S1/S2/S5** (6 h + 4 h). Gate: a real LayerZero message from Arbitrum Sepolia executed on a Stellar testnet OApp; tx hash + scan link in `docs/spikes.md`. **If not by the timebox: 4 h Axelar check or stop and ask the human.**
2. EVM router + Stellar settlement + tests + golden vector + scripts. **HARD GATE end of day 2:** 0.25 USDC `pay()` on Arbitrum → USDC at seller on Stellar → `is_paid` true. If not green, stop and ask.
3. SDK + seller middleware + client + invoice DB + demo API + receipt. Gate: CLI paid call `402 → pay → 202 → 200`.
4. Dashboard + one-button demo + rate limits + hosted deploy. Gate: hosted flow with no wallet, live explorer links.
5. Tests + CI + `doctor` + `retry-lz` + verified contracts. Gate: all green.
6. `e2e` twice + evidence + cost/latency table + README + security note. Gate: checklist complete.
7. Rehearsals + 90-second video + stretch only if green.
8. Buffer; submit before Dec 29, 20:00 UTC.

## Stop and ask the human when

- S1/S2 fail inside the timebox, or the day-2 hard gate is not green.
- A fixed number, contract interface, message layout, asset, chain, rail, price or cap would change.
- A new dependency, service, API key, signup faucet or paid API is needed.
- The request goes beyond MVP, to mainnet, or to real funds.
- A test fails and the only way forward is to weaken an assertion.
- Anything in `ARCHITECTURE.md` is unclear in a way that affects funds, auth or the trust model.

## Score moves to protect

- Day-1 gate spike (not day 2).
- Hosted dashboard + one-button run; one-command local demo; `doctor`; `retry-lz`.
- $0.25 demo API with live Horizon data + async receipt URL.
- Measured cost + latency table; golden vector tests; verified contracts; CI; security note.
- Batching = first stretch. Do not trade Working product points for extra features.

## Recording work

- Append real testnet proofs to `docs/evidence.md` (date, flow, Arbitrum tx, LZ GUID/scan link, Stellar tx, latency, fees). Never invent hashes or links.
- Record spike results in `docs/spikes.md`; measured numbers in `docs/cost-latency.md`; trust model in `docs/security.md`.
- Update `README.md` when "what works" changes.
- Changed this file? Change `AGENTS.md` too (and the reverse).

## Commit structure (so judges can follow the build)

- Commit in small, single-purpose steps. One concern per commit. Do not mix contracts, SDK, scripts, web and docs in one commit unless a change needs them together.
- Subject: `<scope>: <imperative summary>` in 72 characters or less. Scopes: `contracts-evm`, `contracts-stellar`, `sdk`, `web`, `scripts`, `deploy`, `docs`, `evidence`, `ci`, `chore`.
- Add short body bullets for what changed, why, and the checks run.
- Commit code with its tests and the smallest doc update it needs. Keep `deployments/testnet.json` deployment changes and `docs/evidence.md` proofs in separate `deploy:` / `evidence:` commits.
- Author is always `abrcrmb <abrcrmb@users.noreply.github.com>`.
- No trailers of any kind: no `Co-Authored-By`, `Signed-off-by`, or `Generated with` lines. No other contributor names.
- Prefer 1–5 files per commit. Split a large feature by layer (codec, chain reads, middleware, client, tests, docs).
- Never rewrite or force-push history that is already on `origin/main`. Add new commits instead.

## Never do

- No second rail (no Axelar in the MVP), no second EVM chain, no mainnet.
- No token, fee token, points, referrals, subscriptions or streaming.
- No Postgres, Redis, Docker, queues, cloud functions, or serverless-hosted SQLite.
- No committing `.env`, keys, `data/`, `node_modules/`, `.next/`, `out/`, `cache/`, `target/`.
- No hiding TUSDC test-only facts, latency, costs, owner powers, or unfinished stretch work.
- No removing a limitation from a doc; add a note instead.

## Definition of done (MVP)

- `forge test`, `cargo test`, `npm test`, `npm run typecheck`, `npm run build` pass; CI green.
- `scripts/e2e.ts` passes twice: paid call, duplicate invoice rejected, paid retry idempotent, wrong proof not served; links in `docs/evidence.md`.
- `npm run doctor` passes locally and on the host; hosted button runs a full flow with three explorer links.
- README has contract addresses, verified links, 5+ flow links, measured cost/latency table, trust model, honest limits. Stretch features are marked "not built" unless they work on testnet.
