# Event portal submission text and links

Status: ready to paste. The actual portal submission is a manual step and is not done by the repo. Event: Stellar Hacks: Full Orbit. Deadline: 2026-12-29 20:00 UTC.

## Submission text

**Project name:** Passport 402

**Tagline:** Pay for a Stellar API with one HTTP 402. An AI agent pays test USDC on Arbitrum, and a LayerZero message settles it on Stellar.

**Description:**

Passport 402 lets an AI agent on Arbitrum Sepolia pay for an API on Stellar testnet with one HTTP 402 response. The agent pays 0.25 test USDC through `PassportRouter`. LayerZero delivers a fixed message to `PassportSettlement` on Stellar, which pays the seller from a vault and records the payment. The seller reads `is_paid(invoiceId)` and `get_payment(invoiceId)` directly from Stellar before it returns the API response.

The hosted demo needs no wallet or login. A visitor chooses one of three paid endpoints and clicks **Run a paid request**. The page shows the three explorer links and a receipt. A public verifier page and CLI read Stellar directly, without the app database. The SDK client also has optional buyer spend limits. Server retries use a separate executor key with a daily spend cap, and a background sweep serves delayed invoices when nobody is on the page.

**What was built:** Solidity router, Rust `PassportSettlement` LayerZero OApp, TypeScript SDK, Next.js seller app and dashboard, SQLite receipt store, retry executor, verifier, doctor and preflight scripts, CI, and testnet evidence. `PassportRouter` is verified on Sourcify.

**Honest limits:** Testnet only. It uses a custom `passport` payment scheme, an operator-funded vault and ETH float, and owner powers. It is not audited, not trustless, not non-custodial, and not ready for mainnet. `PassportSettlement` is not source-verified; the docs include a rebuild recipe, and a fresh-clone rebuild on 2026-12-26 matched the deployed WASM hash byte for byte.

**Tech stack:** Solidity, Foundry, Rust, Soroban, LayerZero, TypeScript, Next.js, SQLite.

## Links to paste

Required:

- **Repository:** https://github.com/abrcrmb/passport402
- **Hosted demo:** https://passport402.up.railway.app
- **Demo video:** https://github.com/abrcrmb/passport402/blob/main/docs/demo.mp4
- **Demo video direct file (if the form needs a direct file):** https://raw.githubusercontent.com/abrcrmb/passport402/main/docs/demo.mp4

Optional:

- **Dashboard:** https://passport402.up.railway.app/dashboard
- **Public verifier:** https://passport402.up.railway.app/verify
- **README:** https://github.com/abrcrmb/passport402#readme
- **Evidence:** https://github.com/abrcrmb/passport402/blob/main/docs/evidence.md
- **Submission checklist:** https://github.com/abrcrmb/passport402/blob/main/docs/submission-checklist.md

## Current testnet state

As of 2026-12-26 20:11 UTC: the router ETH float holds `0.34` ETH, which covers 51 demo runs at `0.0064738404` ETH each before the `0.005` ETH floor. That equals the full daily-cap ceiling to the deadline (12 runs left on 2026-12-26, then 13 per day for 2026-12-27, 2026-12-28 and 2026-12-29). The deployer holds `0.026848346` ETH. The vault holds `24.25` test USDC and the demo agent holds `10.00` test USDC. The live host cap is 13 demo button runs per UTC day. The float was topped up on 2026-12-26 evening UTC: four OpenFaucet claims of `0.05` ETH to the deployer (Arb txs `0xa38e2cdd7df8991c775d6e4553d537889006d4bec60486f974f39f4a595f7d15` block `341298097`, `0x0ddc2f263c1973ea3fdc8a2847ece238fe724a0ff46c4ba0819635224ca5962e` block `341304805`, `0x818cd4d510e83f7be6cf82ca4de54a5cc0b2e78a9f3d1c60c1b4c58aba3fc246` block `341304849`, `0x848b63b62bc85d9ba2a8f0d6dd6dfc3823db3a6f5739db6e921c26b270caef21` block `341317528`), then `npm run fund` moved `0.15` ETH in `fundGas()` tx `0xc04f587cc0449fd82a633b3a2b398a01ed8f9bdfdc473fdd1e7372be32a2e774` (block `341312054`) and `0.025` ETH in `fundGas()` tx `0xc6299c2fd229c9129b373575333022037571b28274d8500400eccd27651bf5a5` (block `341317614`). Remote `doctor` passed 11/11 and remote `preflight` passed 13/13 at 20:11 UTC.

## Link checks

Last checked before submission: 2026-12-26 18:31 UTC. The repo, hosted demo, dashboard, verifier and demo video page returned HTTP 200 without login. The direct video file returned HTTP 200 (2,535,663 bytes, `application/octet-stream`; it downloads the MP4). `/operator` returned 401, as it should (it needs the operator password). These were HTTP checks only, not a browser review.
