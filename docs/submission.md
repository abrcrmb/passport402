# Event portal submission text and links

Status: ready to paste (reviewed against the live v2 state on 2026-12-27 16:30 UTC). The actual portal submission is a manual step and is not done by the repo. Event: Stellar Hacks: Full Orbit. Deadline: 2026-12-29 20:00 UTC.

## Submission text

**Project name:** Passport 402

**Tagline:** Pay for a Stellar API with one HTTP 402. Pay with standard x402 Stellar test USDC, or let an AI agent pay test USDC on Arbitrum and settle through LayerZero on Stellar.

**Description:**

Passport 402 lets an AI agent pay for an API on Stellar testnet with one HTTP 402 response. Each challenge offers two payment options. The **standard x402 Stellar `exact`** option lets an ordinary x402 client sign a Stellar USDC transfer; the seller verifies and settles it through the x402 facilitator and serves the API after settlement. The **`passport`** option pays 0.25 test USDC on Arbitrum Sepolia through `PassportRouter` (`0x0fd2d7…`); LayerZero delivers a fixed message to `PassportSettlement` (`CDKD4VA…`) on Stellar, which pays the seller from a vault and records the payment. The seller reads `is_paid(invoiceId)` and `get_payment(invoiceId)` directly from Stellar before it returns the API response.

The hosted demo needs no wallet or login. A visitor chooses one of three paid endpoints and clicks **Run a paid request**. The page shows the three explorer links and a receipt. A public verifier page and CLI read Stellar directly, without the app database. The SDK client also has optional buyer spend limits. Server retries use a separate executor key with a daily spend cap, and a background sweep serves delayed invoices when nobody is on the page. The v2 router records each payer and amount and supports owner-only refunds of undelivered payments; router ownership and Stellar owner actions are behind a 2-of-2 multisig on both chains.

**What was built:** Solidity `PassportRouter` and `PassportOwnerMultisig`, Rust `PassportSettlement` v0.2.0 LayerZero OApp with a StellarExpert-validated release WASM (SEP-55/SEP-58 metadata), TypeScript SDK with standard x402 Stellar support (the `passport-fetch` client uses Stellar `exact` by default when a Stellar buyer key is supplied and `--passport` forces the cross-chain route), an off-the-shelf `wrapFetchWithPayment` example, Next.js seller app and dashboard with an on-chain proof panel for refunds, multisig and x402, SQLite receipt store, retry executor, refund and multisig scripts, verifier, doctor and preflight scripts, CI/release workflows, and testnet evidence. The v2 EVM contracts (`PassportRouter` and `PassportOwnerMultisig`) are Sourcify-verified with `exact_match`; Arbiscan source-code status was not confirmed.

**Honest limits:** Testnet only. The cross-chain `passport` option uses an operator-funded vault and ETH float; the standard `exact` option depends on `https://x402.org/facilitator` on testnet and pays the seller directly on Stellar without a router refund path. Owner powers are split across two keys on each chain (2-of-2 multisig, fixed owners, no timelock), not removed. It is not audited, not trustless, not non-custodial, and not ready for mainnet. The EVM v2 contracts are verified on Sourcify, but Arbiscan source-code status was not confirmed. `PassportSettlement` v0.2.0 has a StellarExpert validation record (`status: verified`, release workflow rebuild) and SEP-55/SEP-58 metadata, but no Docker `bldimg` digest.

**Tech stack:** Solidity, Foundry, Rust, Soroban, LayerZero, TypeScript, Next.js, SQLite.

## Links to paste

Required:

- **Repository:** https://github.com/abrcrmb/passport402
- **Hosted demo:** https://passport402.up.railway.app
- **Demo video (v2):** https://github.com/abrcrmb/passport402/blob/main/docs/demo-v2.mp4 (recorded 2026-12-27 on a local instance of the same app, with the live v2 contracts: live 402 with both options, live cross-chain payment in 33 s shown on screen, receipt, `/verify`, refund/multisig panel, Sourcify and 2-of-2 owner read; 85 s, silent captions). The earlier pre-v2 video `docs/demo.mp4` (2026-12-26, v1 contracts) is kept as history.
- **Demo video direct file (if the form needs a direct file):** https://raw.githubusercontent.com/abrcrmb/passport402/main/docs/demo-v2.mp4

Optional:

- **Dashboard:** https://passport402.up.railway.app/dashboard
- **Public verifier:** https://passport402.up.railway.app/verify
- **README:** https://github.com/abrcrmb/passport402#readme
- **Evidence:** https://github.com/abrcrmb/passport402/blob/main/docs/evidence.md
- **Standard x402 live proof (challenge, PAYMENT-SIGNATURE header, PAYMENT-RESPONSE):** https://github.com/abrcrmb/passport402/blob/main/docs/x402-live-proof.json
- **Submission checklist:** https://github.com/abrcrmb/passport402/blob/main/docs/submission-checklist.md

## Current testnet state

As of 2026-12-27 16:27 UTC (v2 contracts, 200M option): the router `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a` holds `0.322397241040187923` ETH float and `11.5` USDC (`usdcCollected`), which covers about 171 passport runs at `0.001854820293091423` ETH each before the `0.005` ETH floor; the live host cap is 13 demo button runs per UTC day (3/13 used today, 10 runs left today). The settlement `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4` holds `22.75` USDC vault. The demo agent holds `8.5` USDC and `0.0051770223` ETH; deployer holds `0.0227865316` ETH; owner 2 holds `0.0039988482` ETH; retry executor holds `24.9148330` XLM; seller holds `2126.0498777` USDC and `8799.6754888` XLM; buyer holds `3.75` USDC. Remote `doctor` passed 11/11 at 16:24 UTC and remote `preflight` passed 13/13 at 16:27 UTC (10 funded demo runs possible now). On 2026-12-27 the hosted seller also served standard x402 Stellar `exact` payments directly on Stellar: official `x402Client`/`x402HTTPClient` client tx `892a5c8e…` (16:08:20Z), official `wrapFetchWithPayment` client with no custom signing code tx `209d48f8…` (4.703 s, 16:08:25Z), and `passport-fetch --stellar-key` (exact is the default with a Stellar key) tx `32ec46fa…` (16:12:21Z); the earlier exact run was tx `c11fcc7a…`. The live 402 challenge, full `PAYMENT-SIGNATURE` header and `PAYMENT-RESPONSE` are in `docs/x402-live-proof.json`. A real refund of an undeliverable `passport` payment completed through multisig proposal 1 (`0xdeee751c…`, 0.25 USDC returned), real v2 browser dashboard/receipt flows succeeded (for example invoice `0xc61d03…c3e4`, Arb tx `0x690bc9f5…`, Stellar tx `64e2bf97…`), the v2 video was recorded from two more live local runs (final invoice `0x04e345f8…`, Arb tx `0x43e8da40…`, Stellar tx `5ebdbf49…`, 33 s; take 1 invoice `0x5eb3d4fa…`, 43 s), and both v2 EVM contracts are Sourcify `exact_match`. New EVM contracts: router `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a`, multisig `0xdc4cef9771468b1296676148e5709075c67bf9e0`; Stellar settlement WASM is StellarExpert `status: verified` from release `v0.2.1` (sha256 `4536a8ec…c48e`). Old v1 contracts are drained and historical (old router 0 ETH and 0 USDC). The live host runs commit `1387bb8` (Railway deployment `b0125b7b-f527-4b64-a0f9-5292fb14946c`, `SUCCESS`, created `2026-12-27T16:32:34Z`): the hosted `/dashboard` shows the new proof panel (browser check 2026-12-28 06:06 UTC, screenshot `docs/dashboard-v2-proof-panel.png`), and the same commit contains the `passport-fetch` exact default. Details in `docs/evidence.md`.

Before v2, as of 2026-12-26 20:11 UTC: router float `0.34` ETH, deployer `0.026848346` ETH, vault `24.25` test USDC, demo agent `10.00` test USDC, remote doctor 11/11 and preflight 13/13. The 2026-12-26 top-up history is kept in `docs/evidence.md`.

## Link checks

Checked on 2026-12-27 16:30 UTC (and 15:35 UTC): repo, hosted home, `/dashboard`, `/verify`, `/api/health`, v2 demo video page and raw MP4 file, `docs/x402-live-proof.json`, evidence and checklist pages, Sourcify lookup/API for both v2 contracts, StellarExpert contract page/API, release page, GitHub Actions run `52125367411`, StellarExpert transaction page and the LayerZero Scan API all returned HTTP 200. `/operator` returned 401, as it should (it needs the operator password). The v2 demo video file is 1,134,198 bytes (85.24 s, sha256 `b94165ac…63b2`) and the raw URL returns `application/octet-stream`; the older pre-v2 `docs/demo.mp4` is 2,535,663 bytes and is kept as history. Arbiscan links returned 403 and the LayerZero Scan web transaction page returned 429 to scripted HTTP requests (bot blocks); both Arbitrum RPC and Horizon confirmed the v2 browser-run transactions, and the LayerZero Scan API returned `DELIVERED / SUCCEEDED`. All 49 unique relative links in `README.md` and `docs/*.md` exist (checked 2026-12-27 16:30 UTC). The hosted `402` challenge on `/api/premium/asset-report` lists `passport` (router `0x0fd2d7…`, settlement `CDKD4VA…`) and `exact` (`stellar:testnet`, seller `GD6VVZ…`, `areFeesSponsored: true`). The real browser flow on v2 was checked separately on 2026-12-27 15:30–15:32 UTC. The v2 video was recorded at 16:15–16:24 UTC from the local app with two more live cross-chain runs (final invoice `0x04e345f8…`, 33 s); the live host was auto-deployed from `main` commit `1387bb8` (Railway deployment `b0125b7b-f527-4b64-a0f9-5292fb14946c`, `SUCCESS`, created `2026-12-27T16:32:34Z`) and the hosted `/dashboard` shows the new proof panel (browser check 2026-12-28 06:06 UTC). All of this is recorded in `docs/evidence.md`.
