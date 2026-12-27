# Judging rehearsal and submission checklist

Event: Stellar Hacks: Full Orbit. Deadline: **2026-12-29 20:00 UTC**. Testnet only.

## Submission status (v2, 2026-12-27 15:12 UTC; new router and settlement live, both x402 options offered, standard `exact` payment and multisig refund proven live, Stellar settlement StellarExpert-validated, 200M gas option, remote doctor 11/11 and preflight 13/13 passed; old v1 contracts drained and historical; tests 161 Vitest + 30 Forge)

### v2 changes delivered on 2026-12-27

- **Standard x402 Stellar scheme:** hosted `402` now lists `passport` and `exact` (`stellar:testnet`, USDC SAC, seller `payTo`, `areFeesSponsored: true`); official `@x402/fetch` + `@x402/stellar` client paid `GET /api/premium/asset-report` (`200` + `PAYMENT-RESPONSE.success: true`, Stellar tx `c11fcc7a…`, buyer USDC `5.00 -> 4.75`, seller `+0.25`). Details in `docs/evidence.md`.
- **Refunds:** v2 `PassportRouter` records `payments[invoiceId]` and exposes owner-only `refund`. Testnet proof with an undeliverable message (invalid seller string, Scan `FAILED / SIMULATION_REVERTED`, Stellar `is_paid` false): multisig proposal 1 returned 0.25 USDC to the payer (`payments.refunded = true`). Script `npm run refund` checks `is_paid`, Scan status and owner 2 gas first.
- **Multisig governance:** router owner is `PassportOwnerMultisig` `0xdc4cef9771468b1296676148e5709075c67bf9e0` (fixed owners `0x30d1…` and `0xb8F9…`, threshold 2). Stellar seller/owner account has 2 signers and thresholds low 1 / medium 2 / high 2. Old v1 router (`0xe2C21C…`) drained (0 ETH, 0 USDC); old vault drained (0 USDC).
- **Stellar WASM verification:** release `v0.2.1` (workflow run `52125367411`, success) built `passport-settlement_v0.2.0.wasm` (50,111 bytes, sha256 `4536a8ec…c48e`) with `source_repo` (SEP-55) and `cliver`/`rsver`/`rssdkver` (SEP-58); the deployed contract `CDKD4VA…` has StellarExpert validation `status: verified` (commit `611f731…`, path `contracts-stellar`). No Docker `bldimg` digest.
- **Lower cost:** router option changed from 700M to 200M gas (`0x0003010011010000000000000000000000000bebc200`); v2 payment LayerZero fee `0.001854820293091423` ETH vs `0.00647384` at 700M, latency 26 s. Hosted server retry/background sweep remains configured with the dedicated executor (`24.9148330` XLM).

| Item | Status | Evidence |
|---|---|---|
| Public repo on `main` | Ready | https://github.com/abrcrmb/passport402 |
| Hosted demo | Ready | https://passport402.up.railway.app |
| Demo video (90 s) | Ready | [`docs/demo.mp4`](demo.mp4), refreshed 2026-12-26: dashboard **Paid endpoint** selector opens with all three options and selects `latest-ledger`; a new scene shows all three live paid endpoints (`asset-report`, `account-summary`, `latest-ledger`) with live Horizon data |
| README: addresses, trust model, honest limits, cost table, flow links | Ready | [`README.md`](../README.md) |
| Tests, typecheck, build | Pass | `npx vitest run`: 17 files, 161 tests; `cd contracts-evm && forge test`: 30 tests in 2 suites; `npm run typecheck`; `npm run build` (v2 changes; rerun after final edits) |
| Hosted health | Pass | `npm run doctor -- --remote https://passport402.up.railway.app`: 11 checks, 11 ok, 0 warn, 0 fail (20:11 UTC, after float top-up to 0.34 ETH) |
| Judging runway | Pass | `npm run preflight -- --remote https://passport402.up.railway.app` at 20:11 UTC: 13 checks, 13 ok, 0 warn, 0 fail; 12 funded demo runs possible now (cap left 12 today, 1/13 used; float covers 51 runs at 0.34 ETH, agent USDC 40, vault 97) |
| Quick top-up targets in `npm run fund` | Pass | `npm run fund -- --float <ETH> --vault <USDC>` accepts targets above the minimums (`0.005` ETH, `5` USDC; defaults `0.01` ETH, `10` USDC); 10 unit tests in `scripts/__tests__/fund-targets.test.ts` (including non-zero exit when the router float ends below the requested `--float` target); `--help` and below-minimum rejection checked on 2026-12-26; commands are in README |
| `PassportSettlement` v0.2.0 release and explorer verification | Pass | Release `v0.2.1` built by StellarExpert workflow (`52125367411`): WASM 50,111 bytes, sha256 `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e`, `source_repo github:abrcrmb/passport402`, `cliver 30.1.0`, `rsver 1.101.0`, `rssdkver 25.1.1`. StellarExpert API for `CDKD4VA…`: `validation.status: verified`, provider StellarExpert, commit `611f731…`. Deployed from the release asset. v1 rebuild hash check (fresh clone, 55,273 bytes, sha256 `550f9dac…63e6`) is historical |
| Standard x402 Stellar payment | Pass | Official `@x402/fetch` + `@x402/stellar` client paid hosted `/api/premium/asset-report`: `200`, `PAYMENT-RESPONSE.success: true`, Stellar tx `c11fcc7a…`, ledger `6472096`, buyer `5.00 -> 4.75` USDC, seller `+0.25` |
| Refund of undelivered payment | Pass | Invalid-seller payment tx `0x2c9d0a47…`, Scan `FAILED / SIMULATION_REVERTED`, Stellar `is_paid: false`; multisig propose `0x4bd77bec…`, confirm `0x2262cf1d…`, execute `0xdeee751c…`; `payments.refunded: true`, 0.25 USDC returned to payer |
| 2-of-2 multisig on both chains | Pass | EVM multisig `0xdc4cef97…` deployed tx `0x23550c21…`, router owner transferred tx `0x5acea1b8…`; Stellar owner SetOptions tx `7c312004…` (signers `GD6V…` + `GAIE…`, thresholds 1/2/2) |
| v2 EVM contracts verified on Sourcify | Pass | `PassportRouter` `0x0fd2…` `exact_match` (matchId `63921598`, verified `2026-12-27T15:28:24Z`); `PassportOwnerMultisig` `0xdc4c…` `exact_match` (matchId `63921620`, verified `2026-12-27T15:28:40Z`); constructor args matched deploy txs; Arbiscan source-code status not confirmed |
| Fresh-browser dashboard payment, receipt and verifier check | Pass | 2026-12-26 16:34-16:36 UTC, fresh hosted browser session on `/dashboard` (0 of 13 runs used); clicked **Run a paid request** with default `/api/premium/asset-report`. UI showed **Paid and served** for invoice `0xfc4fccd7…2d1ef1`; receipt page showed `served`, 0.25 USDC, Arb tx `0xab2f1275…`, Stellar tx `493e14ac…` and the three explorer links; `/verify?invoice=` showed **Payment confirmed on Stellar** with settlement tx `493e14ac…`; another invoice (`0x8e65682d…`) showed **No payment found on Stellar**. Arbiscan and LayerZero Scan pages hit bot checks (403/429 and Cloudflare/Vercel checkpoints); tx existence was checked through Arbitrum RPC, Horizon and Stellar Expert (200). Details in `docs/evidence.md` |
| Fresh-browser judging rehearsal: two clean hosted flow runs | Pass | 2026-12-25, fresh browser contexts on `/dashboard`, clicked **Run a paid request**; UI showed `Paid and served` for invoices `0xf7e5b2…` (29.7 s from click) and `0x0b1e94…` (34 s from click); receipts `served`, 200 OK; three explorer links and screenshot [`docs/judging-run.png`](judging-run.png). An earlier browser attempt (`0xf28e6c…`) settled and served after our automation wait expired; links are in `docs/evidence.md` |
| Two clean hosted e2e runs in a row | Pass | 2026-12-25 11:59 UTC, invoices `0x7a5aa4c2…` and `0xb377ec91…` (28.4 s and 30.7 s end-to-end) |
| Background retry with nobody on the page | Pass | Two controlled proofs: invoice `0xda7ac73a…` served by the sweep at 11:57:27 UTC, and invoice `0xd99bdee7…` served by the sweep at 12:11:16 UTC; no page or click used |
| Second paid endpoint live | Pass | `GET /api/premium/account-summary` paid and served, invoice `0xc6471464…` |
| Simple live-data example endpoint | Pass | `GET /api/premium/latest-ledger` (added in commit `22212fc`) returns a `402` passport challenge on the host; a paid `passport-fetch` call returned HTTP `200` with the live latest ledger (sequence `6435777`), invoice `0x12a7cc42…` |
| Dashboard paid endpoint selector | Pass | `/dashboard` **Paid endpoint** select offers `asset-report`, `account-summary` and `latest-ledger`; `POST /api/demo/run` takes `resource` (default `asset-report`) and rejects unknown values with `400`. Live check: selected `/api/premium/latest-ledger` and clicked **Run a paid request**; receipt `served` with live Horizon ledger sequence `6436530`, invoice `0xf3b6a101…`; details in `docs/evidence.md` |
| Public Stellar verifier page and CLI | Pass | Hosted `/verify` reads Stellar RPC directly (no app database, login or wallet). Live check on 2026-12-26: paid invoice `0xf3b6a101…` returns `200` and **Payment confirmed on Stellar** with seller `GD6VVZ…`, `0.25 USDC` and payer `0x449f…`; unpaid invoice shows **No payment found on Stellar**; invalid `0x1234` shows a validation error. `npm run passport-verify -- <invoiceId>` returned exit `0` for the paid invoice and exit `1` for the unpaid one; 9 mocked tests; screenshot [`docs/verifier-paid.png`](verifier-paid.png) |
| Buyer spend limits in `passport-fetch` | Pass | Optional `--max-price`, `--seller`, `--router` and `--daily-budget` (UTC-day ledger) run before signing or paying; 11 tests in `spend-limits.test.ts`. Live host checks rejected the 0.25 USDC challenge with `--max-price 0.10`, a wrong seller, a wrong router and `--daily-budget 0.10` (exit `1`, no key, no spend file created); a live paid call with `--max-price 0.25 --daily-budget 1` succeeded on 2026-12-26 and recorded `250000` spent in a temporary ledger (`exit 0`); details in `docs/evidence.md` |
| Operator view browser smoke test | Pass | Local seeded `proof_received` invoice in a real browser with HTTP Basic auth (wrong password `401`, correct auth `200`); Retry delivery showed the busy state and message, and the last retry note persisted after refresh; [`docs/operator-retry.png`](operator-retry.png); earlier run [`docs/operator-smoke.png`](operator-smoke.png) |
| Operator auth on the host | Pass | `/operator` without auth returns `401` + `WWW-Authenticate: Basic`; with `operator` + `OPERATOR_TOKEN` returns `200` |
| **Submit the project on the event portal** | **Manual step** | The operator must paste the repo URL, hosted URL and video link in the event submission form before the deadline. This is not automatic. |

## Funded state at 2026-12-27 15:12 UTC (v2, current)

- Router `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a`: ETH float `0.329816522212553615` ETH and USDC `10.50` (`usdcCollected`). Covers about 175 passport runs at `0.0018548` ETH each before the 0.005 ETH floor.
- Settlement `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4`: vault `23.75` USDC.
- Demo agent: `9.50` USDC and `0.0052076` ETH. Deployer: `0.0227865` ETH. Owner 2: `0.004` ETH. Retry executor: `24.9148330` XLM. Seller/owner: `2124.0498777` USDC and `8799.6754888` XLM at 15:12 UTC (before the exact payment and gate updates; see `docs/evidence.md` for latest).
- Buyer `GAIES…`: `4.75` USDC and `9999.9999900` XLM after the standard exact payment.
- Remote `doctor` 11/11 ok and remote `preflight` 13/13 ok at 15:12 UTC. The `preflight` per-run cost constant was then updated to `0.0018548` ETH; a rerun after that change reports about 175 float runs.
- Demo button cap: 1 of 13 runs used on 2026-12-27; resets at 00:00 UTC.

## Funded state before v2 (2026-12-26 20:11 UTC; historical)

- Router ETH float: `0.34` ETH (floor `0.005`, target `0.01`). Covers 51 more demo runs at `0.0064738404` ETH each before the floor. That equals the full daily-cap ceiling to the deadline (12 runs left today + 13 + 13 + 13); the daily cap (13 runs per UTC day) is the tighter limit today (12 runs left with 1/13 used).
- Float top-up on 2026-12-26 evening UTC (19:44-20:11 UTC): four OpenFaucet proof-of-work claims of `0.05` ETH each went to the deployer (Arb txs [`0xa38e2cdd…`](https://sepolia.arbiscan.io/tx/0xa38e2cdd7df8991c775d6e4553d537889006d4bec60486f974f39f4a595f7d15) block `341298097`, [`0x0ddc2f26…`](https://sepolia.arbiscan.io/tx/0x0ddc2f263c1973ea3fdc8a2847ece238fe724a0ff46c4ba0819635224ca5962e) block `341304805`, [`0x818cd4d5…`](https://sepolia.arbiscan.io/tx/0x818cd4d510e83f7be6cf82ca4de54a5cc0b2e78a9f3d1c60c1b4c58aba3fc246) block `341304849` and [`0x848b63b6…`](https://sepolia.arbiscan.io/tx/0x848b63b62bc85d9ba2a8f0d6dd6dfc3823db3a6f5739db6e921c26b270caef21) block `341317528`), then two `npm run fund` runs moved `0.15` ETH in `fundGas()` tx [`0xc04f587c…`](https://sepolia.arbiscan.io/tx/0xc04f587cc0449fd82a633b3a2b398a01ed8f9bdfdc473fdd1e7372be32a2e774) (block `341312054`) and `0.025` ETH in `fundGas()` tx [`0xc6299c2f…`](https://sepolia.arbiscan.io/tx/0xc6299c2fd229c9129b373575333022037571b28274d8500400eccd27651bf5a5) (block `341317614`). Router `0.165` -> `0.34` ETH; deployer `0.001849258` -> `0.026848346` ETH. Details are in `docs/evidence.md`.
- Float top-up on 2026-12-26 at 18:11 UTC: an OpenFaucet proof-of-work claim of `0.05` ETH went to the deployer (Arb tx [`0x5c506f93…`](https://sepolia.arbiscan.io/tx/0x5c506f93cc8c76652dbaeedf64766402b0647f4c068acca1046eff83b887e949), block `341290934`), then `npm run fund -- --float 0.165` moved `0.049` ETH from the deployer to the router in `fundGas()` tx [`0xeaf2ff11…`](https://sepolia.arbiscan.io/tx/0xeaf2ff11af2b2449cb12e8dfb8533294389db8fd2ef8f3ec6a4bee83e41d16a3) (block `341290989`). Router `0.116` -> `0.165` ETH; deployer `0.000849718` -> `0.001849258` ETH. Details are in `docs/evidence.md`.
- Earlier float top-up on 2026-12-26 at 17:35 UTC: `npm run fund -- --float 0.116` moved `0.010547681608199076` ETH from the deployer to the router in `fundGas()` tx [`0x97c2cf82…`](https://sepolia.arbiscan.io/tx/0x97c2cf8264042ff460b0e8a36e9c82818c34edf44e7d8eb15f51d733d831098c) (block `341282851`). Router `0.105452318` -> `0.116` ETH; deployer `0.011397854` -> `0.000849718` ETH. Details are in `docs/evidence.md`.
- Settlement vault: `24.25` USDC (floor `5`, target `10`).
- Demo agent: `10.00` USDC and `0.005231398` ETH. Deployer: `0.026848346` ETH (`0.026848345585683780` ETH on chain).
- Retry executor: `24.9148330` XLM; spend guard ready, 0 of 20 attempts and `5` of `5` XLM left today (UTC day reset; the two runs served by the retry executor cost 0.0170334 XLM each).
- Seller/owner: `2128.2998777` USDC and `8809.1889680` XLM.
- Dashboard endpoint selector live check on 2026-12-25 at 13:44 UTC (`latest-ledger`): invoice `0xf3b6a101…`, receipt `served` with live ledger sequence `6436530`. Costs: Arb gas 0.0000072101 ETH from the agent, LayerZero fee 0.0064738404 ETH from the float, Stellar fee 0.0176633 XLM from the LayerZero executor.
- Top-up on 2026-12-25 at 13:12-13:32 UTC: owner `fund` moved 13 USDC into the vault (Stellar tx [`ee8229dd…`](https://stellar.expert/explorer/testnet/tx/ee8229dd983c7c8324d75274984b591c9301d8de4a1acf99113e1d43c4dacb23), vault 12.00 -> 25.00 USDC). Two OpenFaucet proof-of-work claims of 0.05 ETH each went to the demo agent (Arb tx `0xee4ab1b4…`) and the deployer (Arb tx `0x78e806d8…`); two `fundGas()` calls of 0.045 ETH each took the float 0.031168647 -> 0.121168647 ETH. Details are in `docs/evidence.md`.
- Router `usdcCollected`: `10.00` USDC (the owner can withdraw it).
- Demo button cap: 1 of 13 runs used today; the cap resets at 00:00 UTC. `npm run e2e` and `passport-fetch` payments do not count against this button cap, but they do spend the balances above.
- Link check at 16:39 UTC on 2026-12-26: README has 60 unique HTTP links; 26 returned 200, 20 Arbiscan links returned 403 and 14 LayerZero Scan links returned 429 (scripted-request bot blocks), and the localhost dev URL was skipped. All 21 relative docs links exist. Rehearsal transactions were verified directly on Arbitrum RPC (`status 0x1`), Horizon (`successful: true`) and Stellar Expert (HTTP 200); LayerZero Scan pages hit a Vercel checkpoint in the browser, so the receipt GUID was matched to the on-chain `InvoicePaid` event.

## Final rehearsal runbook

1. Run the read-only hosted checks:
   ```bash
   npm run doctor -- --remote https://passport402.up.railway.app
   npm run preflight -- --remote https://passport402.up.railway.app
   ```
2. Open https://passport402.up.railway.app. Confirm the health cards (router float, settlement vault, demo agent, peers, retry executor, retry spend guard, background retry).
3. Click **Run a paid request** once. Confirm the three explorer links and the receipt.
4. Open `/operator` with username `operator` and the `OPERATOR_TOKEN` value. Confirm the **Retry safety** panel and the waiting list.
5. Confirm `curl -sS -o /dev/null -w '%{http_code}\n' https://passport402.up.railway.app/operator` returns `401`. Check the `402` challenge on a paid endpoint lists both `passport` and `exact` accepts for the v2 router and settlement `CDKD4VA…`.
6. If the judge session needs more runs, check the cap and balances with `npm run preflight` first. Top up with `npm run fund -- --float <ETH> --vault <USDC>` if the runway is low. Targets must be at least `0.005` ETH and `5` USDC; defaults are `0.01` ETH and `10` USDC. Example: `npm run fund -- --float 0.02 --vault 25`. Confirm with remote `doctor` afterwards. Do not change the `lzReceive` gas option unless a fee surge requires it.

## If a run is delayed

- Do not pay again. The invoice is single-use on Arbitrum and Stellar.
- Wait for the background sweep (every 60 s, up to 5 attempts per invoice, 45 s spacing, 15 min window). The dashboard and `/operator` show the last sweep and the last retry note.
- A manual **Retry delivery** on the receipt or `/operator` uses the same server retry executor and does not pay on Arbitrum again.
- If the guard shows `budget_limited`, the reason is one of: low executor balance (reserve 5 XLM), daily spend cap (5 XLM), daily attempt cap (20), invalid/missing key, or a Horizon balance read error. Wait for 00:00 UTC or top up the executor.
- Last-resort fallback with the owner keys: `npm run retry-lz -- --invoice <invoiceId>`. After the v2 multisig setup this needs both `STELLAR_DEPLOY_SECRET` and `STELLAR_OWNER2_SECRET` and owner XLM. For an undeliverable message that should not be settled, use `npm run refund -- --invoice <invoiceId> --tx <arbTxHash>` instead (needs `DEPLOYER_PRIVATE_KEY`, `OWNER2_PRIVATE_KEY` and owner 2 gas ETH).

## Manual submission step

The code, host and docs are ready, but submitting the entry is a manual action on the event portal. Use:

- Repository: https://github.com/abrcrmb/passport402
- Hosted demo: https://passport402.up.railway.app
- Demo video: `docs/demo.mp4` in the repository
- Short description: an AI agent or standard x402 client pays for a Stellar API with one HTTP 402. The `402` offers standard x402 Stellar `exact` and a cross-chain `passport` scheme (Arbitrum Sepolia USDC, LayerZero to Stellar testnet). The seller serves only after settlement succeeds. Testnet only; `passport` uses an operator-funded vault and ETH float; owner powers are 2-of-2 multisigs on both chains; refunds of undelivered payments are owner-gated; not audited, not mainnet ready.
