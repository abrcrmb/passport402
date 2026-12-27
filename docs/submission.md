# Event portal submission text and links

Status: ready to paste. The actual portal submission is a manual step and is not done by the repo. Event: Stellar Hacks: Full Orbit. Deadline: 2026-12-29 20:00 UTC.

## Submission text

**Project name:** Passport 402

**Tagline:** Pay for a Stellar API with one HTTP 402. An AI agent pays test USDC on Arbitrum, and a LayerZero message settles it on Stellar.

**Description:**

Passport 402 lets an AI agent pay for an API on Stellar testnet with one HTTP 402 response. Each challenge offers two payment options. The **standard x402 Stellar `exact`** option lets an ordinary x402 client sign a Stellar USDC transfer; the seller verifies and settles it through the x402 facilitator and serves the API after settlement. The **`passport`** option pays 0.25 test USDC on Arbitrum Sepolia through `PassportRouter` (`0x0fd2d7…`); LayerZero delivers a fixed message to `PassportSettlement` (`CDKD4VA…`) on Stellar, which pays the seller from a vault and records the payment. The seller reads `is_paid(invoiceId)` and `get_payment(invoiceId)` directly from Stellar before it returns the API response.

The hosted demo needs no wallet or login. A visitor chooses one of three paid endpoints and clicks **Run a paid request**. The page shows the three explorer links and a receipt. A public verifier page and CLI read Stellar directly, without the app database. The SDK client also has optional buyer spend limits. Server retries use a separate executor key with a daily spend cap, and a background sweep serves delayed invoices when nobody is on the page. The v2 router records each payer and amount and supports owner-only refunds of undelivered payments; router ownership and Stellar owner actions are behind a 2-of-2 multisig on both chains.

**What was built:** Solidity `PassportRouter` and `PassportOwnerMultisig`, Rust `PassportSettlement` v0.2.0 LayerZero OApp with a StellarExpert-validated release WASM (SEP-55/SEP-58 metadata), TypeScript SDK with standard x402 Stellar support, Next.js seller app and dashboard, SQLite receipt store, retry executor, refund and multisig scripts, verifier, doctor and preflight scripts, CI/release workflows, and testnet evidence. The v2 EVM contracts (`PassportRouter` and `PassportOwnerMultisig`) are Sourcify-verified with `exact_match`; Arbiscan source-code status was not confirmed.

**Honest limits:** Testnet only. The cross-chain `passport` option uses an operator-funded vault and ETH float; the standard `exact` option depends on `https://x402.org/facilitator` on testnet and pays the seller directly on Stellar without a router refund path. Owner powers are split across two keys on each chain (2-of-2 multisig, fixed owners, no timelock), not removed. It is not audited, not trustless, not non-custodial, and not ready for mainnet. The EVM v2 contracts are verified on Sourcify, but Arbiscan source-code status was not confirmed. `PassportSettlement` v0.2.0 has a StellarExpert validation record (`status: verified`, release workflow rebuild) and SEP-55/SEP-58 metadata, but no Docker `bldimg` digest.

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

As of 2026-12-27 15:12 UTC (v2 contracts, 200M option): the new router `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a` holds `0.329816522212553615` ETH float and `10.50` USDC (`usdcCollected`), which covers about 175 passport runs at `0.0018548` ETH each before the `0.005` ETH floor; the live host cap is 13 demo button runs per UTC day (1/13 used today). The new settlement `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4` holds `23.75` USDC vault. The demo agent holds `9.50` USDC and `0.0052076` ETH; deployer holds `0.0227865` ETH; owner 2 holds `0.004` ETH; retry executor holds `24.9148330` XLM. Remote `doctor` passed 11/11 and remote `preflight` passed 13/13 at 15:12 UTC. On 2026-12-27 the hosted seller also served a real standard x402 Stellar `exact` payment (Stellar tx `c11fcc7a…`), and a real refund of an undeliverable `passport` payment completed through multisig proposal 1 (`0xdeee751c…`, 0.25 USDC returned). New EVM contracts: router `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a`, multisig `0xdc4cef9771468b1296676148e5709075c67bf9e0`; Stellar settlement WASM is StellarExpert `status: verified` from release `v0.2.1` (sha256 `4536a8ec…c48e`). Old v1 contracts are drained and historical. Details in `docs/evidence.md`.

Before v2, as of 2026-12-26 20:11 UTC: router float `0.34` ETH, deployer `0.026848346` ETH, vault `24.25` test USDC, demo agent `10.00` test USDC, remote doctor 11/11 and preflight 13/13. The 2026-12-26 top-up history is kept in `docs/evidence.md`.

## Link checks

Last checks: HTTP endpoint checks on 2026-12-27 15:12 UTC for `/api/health` and the hosted `402` challenge (both with v2 contracts and both `accepts` options); deeper link check on 2026-12-26 18:31 UTC. The repo, hosted demo, dashboard, verifier and demo video page returned HTTP 200 without login. The direct video file returned HTTP 200 (2,535,663 bytes, `application/octet-stream`; it downloads the MP4). `/operator` returned 401, as it should (it needs the operator password). These were HTTP checks only, not a browser review.
