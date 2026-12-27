# Passport 402

**Pay for a Stellar API with one HTTP 402.** An AI agent on Arbitrum pays test USDC. A LayerZero message settles the payment on Stellar. The seller checks the Stellar contract and returns the API response.

> **Testnet only.** Arbitrum Sepolia + Stellar testnet, test USDC only, no real funds. This is an operator-run MVP. It is not audited and not ready for mainnet. It offers two payment options in the `402`: the custom cross-chain `passport` scheme and the **standard x402 Stellar `exact` scheme**. The cross-chain path uses an operator-funded vault and ETH float. Owner actions are behind a **2-of-2 multisig** on both chains, refunds of undelivered payments exist on the v2 router, and the Stellar settlement WASM has a StellarExpert validation record (see [Trust model](#trust-model) and the [security note](docs/security.md)).

**Hosted demo:** https://passport402.up.railway.app

**Demo video (90 s):** [docs/demo.mp4](docs/demo.mp4) (refreshed 2026-12-26). Silent, with on-screen captions. It shows the dashboard **Paid endpoint** selector with all three paid endpoints (`asset-report`, `account-summary`, `latest-ledger`), using real values from the 2026-12-25 selector run (invoice `0xf3b6a101…`, latest ledger `6436530`) and the live paid calls for all three endpoints.

**CI:** [![CI](https://github.com/abrcrmb/passport402/actions/workflows/ci.yml/badge.svg)](https://github.com/abrcrmb/passport402/actions/workflows/ci.yml) [![Contracts](https://github.com/abrcrmb/passport402/actions/workflows/contracts.yml/badge.svg)](https://github.com/abrcrmb/passport402/actions/workflows/contracts.yml)

The hosted demo runs the dashboard, three seller APIs (`/api/premium/asset-report`, `/api/premium/account-summary` and `/api/premium/latest-ledger`, 0.25 test USDC each), the public verifier page (`/verify`), the receipt page (`/receipt/<invoiceId>`), the protected operator view (`/operator`), `/api/health`, and a no-wallet demo button that makes the server demo agent pay one invoice and shows the three explorer links (Arbitrum, LayerZero Scan, Stellar). Visitors choose the paid endpoint in the **Paid endpoint** selector (`asset-report`, `account-summary` or `latest-ledger`) before they click the button. To add your own paid endpoint, see the [seller adoption guide](docs/seller-guide.md).

## What works on testnet

- **Passport (cross-chain) flow (v2 contracts):** `402` challenge -> `PassportRouter.pay()` on Arbitrum Sepolia (`0x0fd2d7…`) -> LayerZero (EIDs `40231 -> 40600`, 200M gas option) -> `PassportSettlement` on Stellar testnet (`CDKD4VA…`) -> seller returns `200` after reading Stellar `is_paid`. The v2 router records `payer` and `amount6` per invoice in `payments[invoiceId]`.
- **Standard x402 Stellar `exact` flow:** every challenge now lists a second accept option with `scheme: "exact"`, `network: "stellar:testnet"`, `asset` = USDC SAC, `payTo` = seller, `amount` = price in 7 decimals, `extra.areFeesSponsored: true`. A standard x402 client (`@x402/fetch` + `@x402/stellar`; example in `scripts/x402-client.ts`, `npm run x402-fetch -- <url>`) signs a Soroban USDC transfer authorization. The seller verifies and settles it through the x402 facilitator (`https://x402.org/facilitator/verify` and `/settle`), returns `PAYMENT-RESPONSE` on success, and serves only after settlement succeeds. Every error fails closed (402 or 503). Exact payments go directly from the buyer to the seller on Stellar, so they do not pass through `PassportSettlement` and cannot be shown by `/verify`.
- **Refunds for undelivered payments (v2):** `PassportRouter.refund(invoiceId)` is owner-only (the owner is the 2-of-2 multisig). It returns the on-chain recorded `amount6` to the on-chain recorded `payer` and marks `payments[invoiceId].refunded = true`. `used[invoiceId]` stays true, so the invoice cannot be paid twice; a refunded payment must not be served. `npm run refund -- --invoice <id> [--tx <arbTx>]` refuses when Stellar `is_paid` is true or LayerZero Scan reports DELIVERED/SUCCEEDED, then proposes, confirms and executes the refund through the multisig. Tested on testnet with a deliberately undeliverable payment (invalid seller string): Scan `FAILED / SIMULATION_REVERTED`, 0.25 USDC returned to the payer through multisig proposal 1 (details in `docs/evidence.md`). Refunds return USDC, not the LayerZero fee already spent from the float.
- **Owner governance (v2):** `PassportOwnerMultisig` (`0xdc4cef…`, fixed owners `0x30d1…` and `0xb8F9…`, threshold 2, no owner replacement or timelock) owns the router. The Stellar seller/settlement-owner account now requires 2 signatures (master key + owner 2 signer, thresholds low 1 / medium 2 / high 2) for owner and account actions. The v1 router (`0xe2C21C…`) and v1 settlement (`CBYEBM…`) are drained and kept only as historical evidence; the v1 router has no refund or ownership-transfer function. Standard `exact` payments do not use the router or the Stellar settlement owner powers.
- Seller middleware checks Stellar `is_paid(invoiceId)` and `get_payment(invoiceId)`. `202` while the message is in flight; `200` once settled; the served body is cached for 15 minutes and the cached body needs the `PAYMENT-SIGNATURE` proof with the matching payment tx hash.
- One invoice covers only the challenged URL, including the query string.
- A payment with the wrong seller or amount is marked `failed`, and the seller returns a fresh `402` so the client can pay again.
- Duplicate invoice: `pay()` reverts with `InvoiceUsed`; `used(invoiceId)` is true on Arbitrum. Stellar `payment[invoiceId]` is single-use too.
- Idempotent paid retry: the same proof returns `200` with the same body and no new payment.
- Wrong proof: an unknown invoice returns `402`; a proof for an unpaid invoice returns `202` and its receipt says `proof_received` with no payload. It is never served.
- Receipts: `/api/passport/receipt/<invoiceId>` returns `status`, `baseTx`, `lzGuid`, `stellarTx`, the three explorer links and the payload. When an older row has no `lzGuid` or `stellarTx`, the receipt path fills it before returning: `lzGuid` from LayerZero Scan by `baseTx` (`/v1/messages/tx/<baseTx>`, checked against the router, EIDs and source tx, then stored in SQLite) and `stellarTx` from the settlement contract event. The receipt page omits the LayerZero GUID row when no GUID is available.
- Public verifier: the [hosted verifier page](https://passport402.up.railway.app/verify) and `npm run passport-verify -- <invoiceId>` read `is_paid(invoiceId)` and `get_payment(invoiceId)` directly from `PassportSettlement` on Stellar testnet RPC. No app database, login or wallet. The page accepts an invoice ID with or without `0x` and shows the stored payment record (seller, amount, payer, settled time), the settlement contract and a Stellar Expert link. The CLI supports `--json`, `--rpc-url` and `--settlement`, and exits `0` only when Stellar confirms payment. Screenshot: [`docs/verifier-paid.png`](docs/verifier-paid.png).
- SDK: `@passport402/sdk` (codec, x402 challenge helpers, EVM and Stellar readers, seller middleware, SQLite store, `passportFetch` client, `passport-fetch` and `passport-verify` CLIs).
- Buyer spend limits (`passport-fetch`): optional `--max-price <USDC>`, `--seller <G...|C...>`, `--router <0x...>`, `--daily-budget <USDC>` and `--spend-file <path>`. The client checks the 402 challenge against all limits before it asks for a key, signs or pays; a blocked request exits `1` with the reason. The daily budget uses a local ledger keyed by UTC day (default `~/.passport402/buyer-spend.json`), reserves the payment amount before paying, releases it if the payment call fails, resets at 00:00 UTC, and refuses to pay when the ledger is corrupt or locked. The `passportFetch` SDK option is `spendLimits` (`maxPrice6`, `allowedSeller`, `allowedRouter`, `dailyBudget6`, `spendFile`). These are client-side guards, not contract rules. Live host checks on 2026-12-26 rejected the 0.25 USDC challenge with `--max-price 0.10`, a wrong seller, a wrong router and `--daily-budget 0.10`, all before payment.
- Three paid example endpoints: `GET /api/premium/asset-report`, `GET /api/premium/account-summary` and `GET /api/premium/latest-ledger` (each 0.25 test USDC) are served by `withPassport`. All return live Horizon testnet data: an asset report, an account summary, and the latest closed ledger. The account-summary endpoint was also paid and served on the hosted seller on 2026-12-25 (`passport-fetch`, invoice `0xc6471464…`), and the latest-ledger endpoint was paid and served with live ledger data (`passport-fetch`, invoice `0x12a7cc42…`). The dashboard endpoint selector also ran `latest-ledger` live on 2026-12-25 (invoice `0xf3b6a101…`, receipt `served`). See the [seller adoption guide](docs/seller-guide.md).
- Retry spend guard: server retries are capped per retry fee (`RETRY_MAX_FEE_XLM`, default 2 XLM), keep an executor reserve (`RETRY_RESERVE_XLM`, default 5 XLM), and have daily caps (`RETRY_DAILY_SPEND_XLM` default 5 XLM, `RETRY_DAILY_ATTEMPTS` default 20, reset at 00:00 UTC). The guard fails closed when the key is missing or invalid or the Horizon balance cannot be read; a blocked retry returns reason `budget_limited`. A blocked retry is shown in `/api/health`, the dashboard, `/operator` and remote `doctor`.
- Background retry status: `/api/health` and `/api/dashboard/state` include `retryGuard` and `backgroundRetry` (enabled, interval, limits, last sweep time and counts, skip reason). The last sweep is stored in SQLite `kv` under `bg_retry_status`. A live controlled test on 2026-12-25 proved the sweep settles and serves a delayed invoice with nobody on the page (see [Flow links](#flow-links-real-testnet-transactions)).
- Operator view: `/operator` with HTTP Basic auth (username `operator`, password `OPERATOR_TOKEN`) lists `proof_received` invoices, the retry spend guard, the background sweep status and a last retry note per invoice. Real-browser smoke tests are recorded in [`docs/evidence.md`](docs/evidence.md): [`docs/operator-smoke.png`](docs/operator-smoke.png) and [`docs/operator-retry.png`](docs/operator-retry.png) (Basic auth, Retry delivery and refresh).
- Preflight: `npm run preflight -- --remote <url>` checks the judging runway (remaining demo runs, agent USDC, vault USDC, float ETH, retry guard, background sweep, operator auth gate and a `402` challenge on all paid endpoints).
- Health check: `npm run doctor` (local) and `npm run doctor -- --remote <url>` (hosted).
- End-to-end test: `npm run e2e` runs the full flow and appends proof to `docs/evidence.md` and a measured row to `docs/cost-latency.md`.
- Stuck message recovery: `npm run retry-lz -- --invoice <invoiceId>` (or `--tx <arbTxHash>`) verifies a pending or failed LayerZero message against Stellar EndpointV2 and delivers it with `lz_receive` from the settlement owner.

## How it works

1. The agent calls the paid API without payment. The seller creates an invoice and returns `402` with a `PAYMENT-REQUIRED` header in the x402 v2 shape. `accepts` has two options: (a) `scheme: "passport"`: 0.25 USDC on `eip155:421614` to `PassportRouter` (`0x0fd2d7…`), plus `invoiceId`, `stellarSeller`, `stellarSettlement` (`CDKD4VA…`) and `stellarAsset` in `extra`; and (b) `scheme: "exact"`: `stellar:testnet`, 0.25 USDC (7 dp, amount `2500000`) in the Stellar USDC SAC to the seller, `extra.areFeesSponsored: true`.
   - **Standard `exact` path:** the client signs a Soroban USDC transfer authorization and sends it as `PAYMENT-SIGNATURE`. The seller validates the accepted option against its own offer, calls the facilitator `/verify`, then `/settle`; only if both succeed does it create a paid invoice (with `stellarTx` = settlement tx) and call the handler. The response carries `PAYMENT-RESPONSE` (base64 JSON with `success`, `transaction`, `network`, `payer`). Fees are sponsored (`areFeesSponsored: true`) and the payment settles directly to the seller, outside `PassportSettlement`. The flow is tested live with the official client packages (see `docs/evidence.md`).
2. The agent calls `PassportRouter.pay(invoiceId, stellarSeller, amount6)` on Arbitrum Sepolia. The router marks the invoice used, pulls the USDC into the router, builds the fixed 62-byte (+ seller) message itself, and pays the LayerZero native fee from its ETH float.
3. LayerZero delivers the message to `PassportSettlement` on Stellar testnet. The OApp peer check allows only the configured router address on source EID `40231`. The settlement contract checks the message layout, seller, amount and per-invoice cap, then pays the seller in Stellar USDC from its vault and records `payment[invoiceId]`.
4. The agent sends the proof (`PAYMENT-SIGNATURE`: invoice id and Arbitrum tx hash) to the seller. The proof is only a hint. The seller reads `is_paid(invoiceId)` and `get_payment(invoiceId)` from Stellar; while the message is in flight it returns `202` with `Retry-After: 2` and a receipt link; once paid it calls the handler and returns `200`.
5. Anyone can check the receipt JSON or the explorer links.

Components: Solidity `PassportRouter` (Foundry), Rust `PassportSettlement` OApp (LayerZero Stellar crates), one Next.js app (dashboard, seller API, receipt, demo agent), `@passport402/sdk`, SQLite through Node's built-in `node:sqlite`.

## Deployed contracts and addresses

All addresses below are on testnet and match [`deployments/testnet.json`](deployments/testnet.json).

| What | Where | Address / link |
|---|---|---|
| `PassportRouter` (v2) | Arbitrum Sepolia, chain `421614` | `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a` · [Arbiscan](https://sepolia.arbiscan.io/address/0x0fd2d7e08c2a76c21549f05f574829fbd801e91a) · [deploy tx](https://sepolia.arbiscan.io/tx/0xe9e4c77db7c39a63b57262d3d8409a34d268118d7ad73a2ce00afab4b2618993) |
| `PassportOwnerMultisig` (v2) | Arbitrum Sepolia | `0xdc4cef9771468b1296676148e5709075c67bf9e0` · [Arbiscan](https://sepolia.arbiscan.io/address/0xdc4cef9771468b1296676148e5709075c67bf9e0) · [deploy tx](https://sepolia.arbiscan.io/tx/0x23550c212d0fa1e05d0ac3a993f09e78f25ce2b9c004a94056143f028989890c) · owners `0x30d1…` and `0xb8F9…`, threshold 2 |
| `PassportSettlement` v0.2.0 (v2) | Stellar testnet | `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4` · [Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4) · [deploy tx](https://stellar.expert/explorer/testnet/tx/6448edc272c108ba07f516026ccbedad0c94c8fb31a5da6ad437fa9b95dadf03) · [release WASM](https://github.com/abrcrmb/passport402/releases/tag/v0.2.1_contracts_stellar_passport-settlement_pkg0.2.0_cli30.1.0) · StellarExpert validation status `verified` |
| `PassportRouter` (v1, historical) | Arbitrum Sepolia | `0xe2C21C28542aEF3709C57f18D4286b492a42B0AD` · drained (0 ETH, 0 USDC); kept as evidence, no refund function |
| `PassportSettlement` (v1, historical) | Stellar testnet | `CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4` · vault 0 USDC; kept as evidence |
| LayerZero EndpointV2 | Arbitrum Sepolia (EID `40231`) | `0x6edce65403992e310a62460808c4b910d972f10f` |
| LayerZero EndpointV2 | Stellar testnet (EID `40600`) | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` |
| Test USDC | Arbitrum Sepolia (6 dp) | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` |
| Test USDC SAC | Stellar testnet (7 dp) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) |
| Seller (and Stellar settlement owner, 2-signature multisig) | Stellar testnet | `GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26` · [account](https://stellar.expert/explorer/testnet/account/GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26) · signers `GD6V…` and `GAIE…`, thresholds low 1 / medium 2 / high 2 |
| Demo agent | Arbitrum Sepolia | `0x449FE2D2c2f40223Ca2F9AF1e181b58D7307bD1c` · [Arbiscan](https://sepolia.arbiscan.io/address/0x449FE2D2c2f40223Ca2F9AF1e181b58D7307bD1c) |
| Deployer / multisig owner 1 | Arbitrum Sepolia | `0x30d1e018A914Bd5cc635E4eDE91fc3fD1852F2b7` · [Arbiscan](https://sepolia.arbiscan.io/address/0x30d1e018A914Bd5cc635E4eDE91fc3fD1852F2b7) |
| Owner 2 / EVM multisig signer / Stellar signer | Arbitrum Sepolia + Stellar testnet | `0xb8F93Cdfc568991fA131AE3934FeE0C278eD6cf1` (EVM) · `GAIESLJF4JKF4HWHBI4QDTMGGHCTCSUIFILADTJISVOVV5TXJX2BASAO` (Stellar) |

Peers are set in both directions for v2: router `stellarPeer` = `0xd43e5404bbc4bec80dbaa679b433c345eacd7c12670edf172fb11688729851db`; settlement `evm_router` = `0x0000000000000000000000000fd2d7e08c2a76c21549f05f574829fbd801e91a` for EID `40231`.

Current router `lzReceive` option: **200,000,000 gas**, encoded as `0x0003010011010000000000000000000000000bebc200`. With this option the LayerZero quote is about 0.0018548 ETH per payment (measured `0.001854820293091423` ETH on 2026-12-27), down from 0.00647384 ETH at the old 700M option; see [Measured cost and latency](#measured-cost-and-latency). The v2 router was deployed with this option; changing it later needs a multisig proposal.

### Verification status (honest)

**v2 (current deployment, 2026-12-27):**
- **`PassportSettlement` v0.2.0 (`CDKD4VA…`): StellarExpert validation `verified`.** The WASM was built by the `stellar-expert/soroban-build-workflow` GitHub Actions release workflow for tag `v0.2.1` (run `52125367411`, success), from commit `611f7316bed0da2e8c31078d00185705583c569f`. Release asset `passport-settlement_v0.2.0.wasm` is 50,111 bytes, sha256 `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e`. On-chain metadata (`stellar contract info meta --wasm`): `source_repo github:abrcrmb/passport402`, `cliver 30.1.0#91ab0ef30cfe5c01264433970f496d54fac70b7a`, `rsver 1.101.0`, `rssdkver 25.1.1#94c2a3b3a5ded6b9cf9cef0c207bf8804f3eb294`. StellarExpert API for the contract returns `validation: { provider: StellarExpert, repository: https://github.com/abrcrmb/passport402, commit: 611f7316bed0da2e8c31078d00185705583c569f, path: contracts-stellar, package: passport-settlement, make: build-dependencies, status: verified }`. No Docker is available in the build VM, so the WASM has no `bldimg` container digest; the StellarExpert workflow rebuild and record above are the verification.
- **`PassportRouter` v2 (`0x0fd2…`) and `PassportOwnerMultisig` (`0xdc4c…`): source in the repo, not yet verified on Sourcify or Arbiscan.** Source is [`contracts-evm/src/PassportRouter.sol`](contracts-evm/src/PassportRouter.sol) and [`contracts-evm/src/PassportOwnerMultisig.sol`](contracts-evm/src/PassportOwnerMultisig.sol), solc `0.8.24`, optimizer on, 200 runs; Foundry tests cover the new refund, payment record, ownership transfer and 2-of-2 multisig paths (30 tests pass). The v1 router was verified on Sourcify; that record does not cover the v2 bytecode.
- **LayerZero EIDs and endpoints:** unchanged from v1 (`40231` Arbitrum Sepolia, `40600` Stellar testnet); `npm run doctor` checks the LayerZero deployments registry.

**v1 (historical, superseded by the v2 rows above):**

- **`PassportRouter` (v1): verified on Sourcify.** Sourcify reports `exact_match` for both creation and runtime bytecode, verified `2026-12-22T10:51:56Z`, matchId `62950638` (check it at [Sourcify lookup](https://sourcify.dev/#/lookup/0xe2C21C28542aEF3709C57f18D4286b492a42B0AD) or the [Sourcify v2 API](https://sourcify.dev/server/v2/contract/421614/0xe2C21C28542aEF3709C57f18D4286b492a42B0AD)). Source is [`contracts-evm/src/PassportRouter.sol`](contracts-evm/src/PassportRouter.sol), solc `0.8.24`, optimizer on, 200 runs. I did not confirm Arbiscan source-code status; Sourcify is the verification used here.
- **`PassportSettlement` (v1): not source-verified.** Explorer and registry routes were checked on 2026-12-26 and none could verify it (details in [`docs/evidence.md`](docs/evidence.md)). The deployed WASM records only `rsver` `1.91.0` and `rssdkver` `25.1.1`: it has no `cliver`, no SEP-58 build metadata and no SEP-55 `source_repo`. StellarExpert has no validation record and accepts validation only from its GitHub Actions workflow; BlockSmith Soroban Verifier preflight returned `build_environment.kind: unsupported` (`missing_toolchain_pair`); Stellar Registry has no entry and is not a verifier; Soroban Registry had no working API; Stellar Chain has no source field. The source is [`contracts-stellar/passport-settlement`](contracts-stellar/passport-settlement); it built with `cargo build --target wasm32v1-none --release -p passport-settlement` (WASM 55,273 bytes at deploy). `stellar contract fetch --id CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4 --network testnet` returns a 55,273-byte WASM with sha256 `550f9dac70c7fa215a746b8b95db19baea7e936ab952439f8a4c742a7f7863e6`. The Stellar Expert link above shows the deployed contract and its deploy transaction; treat the WASM as unverified source. A fresh-clone rebuild on 2026-12-26 with the recipe below (commit `6f29d4b`, Rust `1.91.0`, target `wasm32v1-none`, Node `24.22.1`) produced a 55,273-byte WASM with the same sha256 `550f9dac70c7fa215a746b8b95db19baea7e936ab952439f8a4c742a7f7863e6`, byte-identical to the WASM fetched from Stellar testnet RPC.
- **LayerZero EIDs and endpoints:** `npm run doctor` checks the LayerZero deployments registry (`https://metadata.layerzero-api.com/v1/metadata/deployments`) and finds EID `40231` under `arbsep-testnet` and EID `40600` under `stellar-testnet` (both v2 entries). Those v2 registry entries do not publish endpoint addresses, so the endpoint addresses above come from the registry resolution recorded in `deployments/testnet.json` and from on-chain peer/config checks, not from a registry endpoint field.
- The router's constructor arguments (owner, EndpointV2, USDC, Stellar EID, zero peer at deploy, initial 2,000,000 gas option) are in [`scripts/deploy-evm.ts`](scripts/deploy-evm.ts). The peer and gas option were set later by owner transactions listed in [`docs/evidence.md`](docs/evidence.md).

### Rebuild `PassportSettlement` and compare the hash

**v2 (current, `CDKD4VA…`)**: release asset [`passport-settlement_v0.2.0.wasm`](https://github.com/abrcrmb/passport402/releases/download/v0.2.1_contracts_stellar_passport-settlement_pkg0.2.0_cli30.1.0/passport-settlement_v0.2.0.wasm) is 50,111 bytes, sha256 `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e`. It was built from tag `v0.2.1` (commit `611f731`) by the StellarExpert `soroban-build-workflow` release workflow with Rust `1.101.0` (pinned in [`contracts-stellar/rust-toolchain.toml`](contracts-stellar/rust-toolchain.toml)), target `wasm32v1-none`, `make_target: build-dependencies` ([`contracts-stellar/Makefile`](contracts-stellar/Makefile) runs `npm ci` and `npx build-utils-rust resolve`), and Stellar CLI `30.1.0`. The workflow also publishes a GitHub build attestation and the StellarExpert validation record (`status: verified`, commit `611f731…`). To rebuild yourself:

```bash
git clone https://github.com/abrcrmb/passport402.git
cd passport402
git checkout v0.2.1
cd contracts-stellar
make build-dependencies
cargo build --target wasm32v1-none --release -p passport-settlement
sha256sum target/wasm32v1-none/release/passport_settlement.wasm
```

Expected result: `50,111` bytes and sha256 `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e`. The release workflow ran this build on GitHub's runner; it was not rerun locally in this VM (no Docker, and the local Rust toolchain was 1.90.0). The deployed contract's WASM hash from StellarExpert matches the asset sha256 above. Deploy a prebuilt release asset with `npm run deploy:stellar -- --wasm <path>`; the live v2 settlement was deployed from this release asset, not from a local build.

**v1 (historical)**: the old settlement (`CBYEBM…`) had no build metadata and no validation record. Its fresh-clone rebuild recipe on 2026-12-26 matched byte for byte (55,273 bytes, sha256 `550f9dac…63e6`); the details below are kept for history.

v1 toolchain used at deploy: Rust `1.91.0` with target `wasm32v1-none`, Cargo from Rust `1.91.0`, `soroban-sdk` `25.1.1` and LayerZero Stellar crates `4.0.28` (the current [`contracts-stellar/rust-toolchain.toml`](contracts-stellar/rust-toolchain.toml) pins Rust `1.101.0` for v0.2.0), with versions locked in [`contracts-stellar/Cargo.lock`](contracts-stellar/Cargo.lock) and [`contracts-stellar/package-lock.json`](contracts-stellar/package-lock.json). The release profile (`opt-level = "z"`, `lto = true`, `codegen-units = 1`, `strip = "symbols"`, `panic = "abort"`) is in [`contracts-stellar/Cargo.toml`](contracts-stellar/Cargo.toml). Node was `24.22.1` (Node `>= 22.12` is required).

```bash
git clone https://github.com/abrcrmb/passport402.git
cd passport402/contracts-stellar
npm ci
npx build-utils-rust resolve --cwd . --cargo-dir .
# rustc 1.91.0, target wasm32v1-none (from rust-toolchain.toml)
cargo build --target wasm32v1-none --release -p passport-settlement
sha256sum target/wasm32v1-none/release/passport_settlement.wasm
```

The same command runs from the repo root as `npm run build:stellar`. v1 expected result: `55,273` bytes and SHA-256 `550f9dac70c7fa215a746b8b95db19baea7e936ab952439f8a4c742a7f7863e6`. A matching hash shows your rebuild matches the deployed WASM. This recipe was run on 2026-12-26 from a fresh clone of commit `6f29d4b` on Linux x86_64 (Node `24.22.1`, npm `11.19.1`, rustc `1.91.0`, cargo `1.91.0`): the rebuilt WASM was `55,273` bytes with SHA-256 `550f9dac70c7fa215a746b8b95db19baea7e936ab952439f8a4c742a7f7863e6`, and `cmp` reported it byte-identical to the WASM fetched from Stellar testnet RPC.

## Flow links (real testnet transactions)

All links are from [`docs/evidence.md`](docs/evidence.md), where the full details and fees are recorded.

### v2 (2026-12-27, current contracts)

- **Passport flow with the 200M option (`npm run gate:pay`):** 0.25 USDC settled on the new settlement in 26 s. [Arb tx](https://sepolia.arbiscan.io/tx/0x89076b8ed57236c134c954844f9a0b01e7c32184492ce0c3dc1e8cec64c23d68) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x89076b8ed57236c134c954844f9a0b01e7c32184492ce0c3dc1e8cec64c23d68) (DELIVERED / SUCCEEDED) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/43738ba26dac4532a4ffa091384b03ce547b5c67155ecfa40798d4b8e91181fd) (invoice `0x4eae16d5…`, LayerZero fee `0.001854820293091423` ETH, Stellar fee `0.0193166` XLM).
- **Standard x402 Stellar `exact` payment (official `@x402/fetch` + `@x402/stellar` client):** `GET /api/premium/asset-report` returned `200` with `PAYMENT-RESPONSE` `{ success: true, transaction: c11fcc7a…, network: stellar:testnet, payer: GAIES… }`. [Stellar settlement tx](https://stellar.expert/explorer/testnet/tx/c11fcc7adb17a311d0b4891c7e7ff4ec0c9994e7d3d71103602e4bbaaca06256) (ledger `6472096`, fee `11698` stroops, buyer USDC `5.00 -> 4.75`, seller `+0.25`). No Arbitrum transaction and no `PassportSettlement` record for this path.
- **Refund of an undeliverable payment through the 2-of-2 multisig:** invoice `0x71ead16d…` paid with invalid seller string. [Arb pay tx](https://sepolia.arbiscan.io/tx/0x2c9d0a47bee0aaa382aeb591e83befe9becc6eb71fe1e92757672e8923388db9) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x2c9d0a47bee0aaa382aeb591e83befe9becc6eb71fe1e92757672e8923388db9) (`FAILED / SIMULATION_REVERTED`) · multisig [propose](https://sepolia.arbiscan.io/tx/0x4bd77bece13f430361465a971235cb213f469cb85b5f381d7c245ca797183163), [confirm](https://sepolia.arbiscan.io/tx/0x2262cf1dea39b00874a83cfb1104aac12f79a36d5cbc1b98dd0a95f42db7139a), [execute](https://sepolia.arbiscan.io/tx/0xdeee751ce98cb24801a9980451c599f58a5ea59deb9b1452ef911db0fce870de) (0.25 USDC returned to the payer, `payments.refunded = true`).
- **Governance setup:** [multisig deploy](https://sepolia.arbiscan.io/tx/0x23550c212d0fa1e05d0ac3a993f09e78f25ce2b9c004a94056143f028989890c) · [router ownership transfer](https://sepolia.arbiscan.io/tx/0x5acea1b8ba18b8d83c328a61ca0e969f23e20081b2ef49661b1907068c99e234) · [Stellar owner 2-signature SetOptions](https://stellar.expert/explorer/testnet/tx/7c3120043fcf607e7a4ee32aa4455cec98e640f85892a861b804a33af2159f15).

### v1 history (2026-12-22 to 2026-12-26, old contracts)

- **Day-2 gate (`npm run gate:pay`), 0.25 USDC settled:** [Arb tx](https://sepolia.arbiscan.io/tx/0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65) (invoice `0x3a61a3f6…`, `is_paid` true in 31 s).
- **Day-2 gate, second payment:** [Arb tx](https://sepolia.arbiscan.io/tx/0xa02d8d199e5a16ca4abf75291d6ace8f38bb0b61b5cb089b1dc4e2ec52a19032) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0xa02d8d199e5a16ca4abf75291d6ace8f38bb0b61b5cb089b1dc4e2ec52a19032) (27 s, Arb gas fee 0.00000679 ETH).
- **Step-3 CLI (`passport-fetch`) against a local seller:** [Arb tx](https://sepolia.arbiscan.io/tx/0xfad1782792b4bfc4c5c0fe878e8ee18128d5cf207e2765260d97e1354935c34d) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0xfad1782792b4bfc4c5c0fe878e8ee18128d5cf207e2765260d97e1354935c34d) (402 -> pay -> 202 -> 200 in 49 s).
- **Dashboard demo run (`POST /api/demo/run`):** [Arb tx](https://sepolia.arbiscan.io/tx/0x58202543299fbd16ba7fdb70dc84d98bb7489c35b146eb7818747da9185a28e2) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x58202543299fbd16ba7fdb70dc84d98bb7489c35b146eb7818747da9185a28e2) (200 OK in 34 s).
- **Hosted demo run (after receipt `stellarTx` fix):** [Arb tx](https://sepolia.arbiscan.io/tx/0x872e34a9588aa2831857873c199825f7506a4853e2fdd99cb5aea0d6e110a9c3) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x872e34a9588aa2831857873c199825f7506a4853e2fdd99cb5aea0d6e110a9c3) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/a944b67543dad1dd2b6c8d2180117bb62cf063b6d7888d35d416f9230ea67462) (47 s from challenge to served; all three links on the receipt).
- **Final `npm run e2e` run 1 (hosted):** [Arb tx](https://sepolia.arbiscan.io/tx/0x9234a74c26a9b59f018edb019f98a5773e46226760d088d0bb62f0115ad42ba9) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x9234a74c26a9b59f018edb019f98a5773e46226760d088d0bb62f0115ad42ba9) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/5ed0d896c6032917d17ea220aedb61ff8dd040a961846fa38a56241310fe2c45) (invoice `0x5c6c2fde…`, delivered by the executor, 39.2 s end-to-end).
- **Final `npm run e2e` run 2 (hosted):** [Arb tx](https://sepolia.arbiscan.io/tx/0x03d36f0cfcf1a1b7a959a0328b7ed3a094d95419040db461fb0fa4eb46758d3d) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x03d36f0cfcf1a1b7a959a0328b7ed3a094d95419040db461fb0fa4eb46758d3d) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/eea71d51db2156390ac0029c000d8641ae91a76123273ffaf34b5e1ef659a9b3) (invoice `0x344ee027…`, delivered by the executor, 32.9 s end-to-end).
- **Hosted demo button run on the 2026-12-24 build:** [Arb tx](https://sepolia.arbiscan.io/tx/0x6ed8a2a192c30b44ae9a610c976ca20b21446117535f4a4dfee4453a68d0785d) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x6ed8a2a192c30b44ae9a610c976ca20b21446117535f4a4dfee4453a68d0785d) (DELIVERED, destination SUCCEEDED) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/1b9c8d26b27125eb628d41f70e748348967a255dffba6a6be7a7a4e30cd63e5f) (invoice `0xcbe12f55…`, 30 s from challenge to 200; receipt `served`).
- **Manual retry of a stuck message during a Stellar fee surge:** [Stellar tx](https://stellar.expert/explorer/testnet/tx/88889078e2f148034b381188e06be2b3e9c741ef02cfb7613d2f47de582f3892) (invoice `0xe430cb44…`, owner called `lz_receive` with the verified GUID and payload; fee 7.52 XLM; seller +0.25 USDC; hosted seller then served it). Other manual retries: `d2cbac75…` (14.46 XLM), `e7e2e9a2…` (20.38 XLM), `7096203c…` (23.78 XLM); all are in `docs/evidence.md`.

- **Background retry with nobody on the page (2026-12-25):** the owner paused settlement, a hosted demo call paid on Arbitrum and timed out (`pending: true`); after unpause, the 11:57:27 UTC background sweep ran `attempted=1, served=1` and served invoice `0xda7ac73a…` with no browser or button. [Arb tx](https://sepolia.arbiscan.io/tx/0x8e1b17b8b6a6df17e8f813eb9d39e1118e75eec8bc2408c7b3ce0815be05f2c6) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x8e1b17b8b6a6df17e8f813eb9d39e1118e75eec8bc2408c7b3ce0815be05f2c6) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/fb70af69a476504142f1e77e0330cb5e58c2a4728b6ff50a970f768a520a47c8) (executor `GBRD2R6…`, fee 0.0170334 XLM). Pause/unpause txs are in `docs/evidence.md`.
- **Second paid endpoint (`account-summary`, 2026-12-25):** `passport-fetch` paid 0.25 USDC and received the live Horizon account summary. [Arb tx](https://sepolia.arbiscan.io/tx/0x6d12bea4fbe268caf773b823bd711d8c166eaf782c4b322f434ae2d24fea8c2a) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x6d12bea4fbe268caf773b823bd711d8c166eaf782c4b322f434ae2d24fea8c2a) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/7f40dc743830307580e20143da1c0a5688ab6904efb71730f1e1012d0fd7cf1a) (invoice `0xc6471464…`).
- **Live-data example endpoint (`latest-ledger`, 2026-12-25):** `passport-fetch` paid 0.25 USDC and received the latest closed Stellar testnet ledger from Horizon (sequence `6435777`, hash `f7941149…`, closed 12:42:24 UTC). [Arb tx](https://sepolia.arbiscan.io/tx/0xb5cf7d63b204b321036b270f9011159a39417b3bf8e6ba8771d2021813062b56) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0xb5cf7d63b204b321036b270f9011159a39417b3bf8e6ba8771d2021813062b56) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/d57ea31689cce7992124564ec46d1b6df04ba9912d1952bf471de31a060818c7) (invoice `0x12a7cc42…`).
- **Dashboard endpoint selector (`latest-ledger`, 2026-12-25):** selected `/api/premium/latest-ledger` in the dashboard **Paid endpoint** selector and clicked **Run a paid request**; receipt `served` with the live Horizon ledger (sequence `6436530`, hash `c6a3f75f…`, closed 13:45:09 UTC). [Arb tx](https://sepolia.arbiscan.io/tx/0x8b19fd05c9816996ed9bdf3dfe96afcf91e16f324a377a1f8f9a6f10e9402c03) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x8b19fd05c9816996ed9bdf3dfe96afcf91e16f324a377a1f8f9a6f10e9402c03) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/a31843050b3872b37d5ee5e19e771bffb452ac7b1d5f9863ad8f7706047cc62f) (invoice `0xf3b6a101…`).

- **Judging rehearsal, two clean fresh-browser hosted runs (2026-12-25):** run 1 (invoice `0xf7e5b2…`, UI `Paid and served`, 29.7 s from click) [Arb tx](https://sepolia.arbiscan.io/tx/0x9f8aef904978913d1783625aa32861f788986560a77df8aaa67bc5d1eab0b78f) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x9f8aef904978913d1783625aa32861f788986560a77df8aaa67bc5d1eab0b78f) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/74a3b7643e68179e75da0bbb1ea0b259c2987a235d21067120ea76ee90772365) (settled by the retry executor `GBRD2R6…`, fee 0.0170334 XLM). Run 2 (invoice `0x0b1e94…`, UI `Paid and served`, 34 s from click) [Arb tx](https://sepolia.arbiscan.io/tx/0x9f59e171922058624ab3ed7ebc256883023b39d87409667d5810201d68add7f9) · [LayerZero Scan](https://testnet.layerzeroscan.com/tx/0x9f59e171922058624ab3ed7ebc256883023b39d87409667d5810201d68add7f9) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/721a4a555a86a85cd231fe119e3e446e3002c367ec1ecfb0df720199c1d57e8d) (LayerZero executor, fee 0.0176633 XLM). Screenshot: [`docs/judging-run.png`](docs/judging-run.png). An earlier browser attempt (`0xf28e6c…`, [Arb tx](https://sepolia.arbiscan.io/tx/0x5b643885ab8cad770093168f5f4f4cd773ba3693d4c10517d03b242a9fc6741f) · [Stellar tx](https://stellar.expert/explorer/testnet/tx/7ee8164369dd3f6ff4ec39eed220939a4dc8eb9f8aaa07e4a240f9bb86e81878)) settled and served after our automation wait expired; details in [`docs/evidence.md`](docs/evidence.md).

Earlier failed executor deliveries and their fixes are also recorded in `docs/evidence.md` and `docs/spikes.md` S5.

## Measured cost and latency

**v2 (current, 200M gas option, measured on testnet 2026-12-27):**

| Run | Arb gas fee (ETH) | LayerZero fee (ETH) | Stellar fee (XLM) | Latency | Notes |
|---|---|---|---|---|---|
| v2 passport `gate:pay` | 0.000007591 | 0.001854820 | 0.0193166 (executor pays) | 26 s paid -> `is_paid` | [Arb](https://sepolia.arbiscan.io/tx/0x89076b8ed57236c134c954844f9a0b01e7c32184492ce0c3dc1e8cec64c23d68) · [Stellar](https://stellar.expert/explorer/testnet/tx/43738ba26dac4532a4ffa091384b03ce547b5c67155ecfa40798d4b8e91181fd) |
| v2 standard x402 `exact` | 0 (agent pays no Arbitrum gas) | 0 | 0.0011698 (11,698 stroops, facilitator-sourced Stellar tx) | 200 body at `fetchedAt 15:09:01.526Z`, settlement at `15:09:00Z` | [Stellar](https://stellar.expert/explorer/testnet/tx/c11fcc7adb17a311d0b4891c7e7ff4ec0c9994e7d3d71103602e4bbaaca06256) · buyer paid 0.25 USDC directly to seller |
| v2 refund proof | 0.0000075-ish (payer tx) + multisig txs paid by owner keys | 0.001854820 (non-refundable LZ fee) | 0 | n/a | [pay](https://sepolia.arbiscan.io/tx/0x2c9d0a47bee0aaa382aeb591e83befe9becc6eb71fe1e92757672e8923388db9) · [execute](https://sepolia.arbiscan.io/tx/0xdeee751ce98cb24801a9980451c599f58a5ea59deb9b1452ef911db0fce870de) |

At the 200M option, 0.0018548 ETH per passport payment is about 3.5x cheaper than the v1 700M option (0.00647384 ETH). Current float `0.3298165` ETH covers about 175 passport runs above the 0.005 ETH floor; the daily demo cap remains the tighter limit. The standard `exact` option uses Stellar USDC only and no router float. The refund proof's LayerZero fee is spent even though the payment is refunded.

**v1 history (2026-12-22 to 2026-12-26, 700M gas option, old contracts):** measured from the two final `npm run e2e` runs on the hosted seller (2026-12-22). Full rows and notes: [`docs/cost-latency.md`](docs/cost-latency.md).

| Run | Arb gas fee (ETH) | LayerZero fee (ETH) | Stellar fee (XLM) | Paid -> settled (s) | End-to-end (s) |
|---|---|---|---|---|---|
| e2e hosted run 1 | 0.000006919 | 0.00647384 | 23.1279 (231,279,615 stroops) | 33 | 39.2 |
| e2e hosted run 2 | 0.000006915 | 0.00647384 | 23.1279 (231,279,615 stroops) | 28 | 32.9 |

The clean-clone judge-path run on 2026-12-22 13:33 UTC (same hosted seller) took 46.2 s end to end: Arbitrum gas 0.000008034 ETH, LayerZero fee 0.00647384 ETH, Stellar fee 31.0399 XLM (310,399,761 stroops), paid -> settled 41 s. The full row is in [`docs/cost-latency.md`](docs/cost-latency.md). The hosted demo button run on 2026-12-24 12:25 UTC (same hosted seller, new build) took 30 s from challenge to 200: Arbitrum gas 0.000006915 ETH, LayerZero fee 0.00647384 ETH, Stellar fee 0.0177 XLM (176,614 stroops), paid -> settled 16 s. The full row is in [`docs/cost-latency.md`](docs/cost-latency.md).

How to read these numbers:

- **Arb gas fee** is paid by the agent (about 7e-6 ETH per `pay()` on Arbitrum Sepolia testnet). The agent pays nothing on Stellar.
- **LayerZero fee** is paid from the router's ETH float. It is set by the `lzReceive` gas option: 0.00093 ETH at 100M gas, 0.00185 ETH at 200M, 0.00463 ETH at 500M, 0.00647 ETH at 700M. The v1 runs used the 700M option because the Stellar testnet fee surge on Dec 22 made lower options fail executor simulation. The v2 router uses the 200M option; its 2026-12-27 payment succeeded with a `0.00185482` ETH fee and 26 s latency (recorded above).
- **Stellar fee** is paid by the LayerZero executor on the normal path (23.13 XLM per delivery during the surge) and by the contract owner on a manual `lz_receive` retry. Earlier deliveries cost 2.19, 5.20 and 7.52 XLM; manual retries cost 7.52, 14.46, 20.38 and 23.78 XLM.
- **End-to-end** is 402 challenge to 200 body. Earlier runs: 27-31 s (day-2 gate, Arb tx to `is_paid`), 34 s (dashboard demo), 47-49 s (step-3 CLI and hosted demo).
- **Seller +0.25 USDC** on Stellar for each settled invoice; the vault decreases by 0.25 USDC.

After the two `npm run e2e` runs on `https://passport402.up.railway.app` on 2026-12-25 (both passed; see [`docs/evidence.md`](docs/evidence.md) and [`docs/cost-latency.md`](docs/cost-latency.md)): router float 0.095907 ETH (floor 0.005, target 0.01; about 14 demo runs at 0.0064738404 ETH each before the floor; the live host cap was 14 runs per UTC day at that time), vault 14.5 USDC (floor 5, target 10), demo agent 13.25 USDC and 0.000328 ETH, seller 2138.0498777 USDC, deployer 0.000104 ETH. Each run cost 0.00647384 ETH of LayerZero fee from the float, 0.25 USDC from the vault, 0.0000072 ETH of Arbitrum gas from the agent and 0.0176 XLM of Stellar fee paid by the LayerZero executor. At that time the router held 9.25 USDC collected from all paid attempts (`usdcCollected`); the owner can withdraw it. `npm run doctor -- --remote` passed with no warnings at that time (11 checks, 11 ok, on `passport402.up.railway.app`, 2026-12-25); local doctor passed on 2026-12-22 (11 checks, 11 ok). After the 2026-12-25 13:32 UTC top-up and the 13:44 UTC dashboard endpoint selector run (`latest-ledger`), the funded state at 13:46 UTC on 2026-12-25 was: float `0.114694806` ETH, vault `24.75` USDC, demo agent `10.50` USDC and `0.005245240` ETH, seller `2127.7998777` USDC, retry executor `24.9148330` XLM, deployer `0.005103959` ETH; 7 funded demo runs were possible then (6 of 13 used that day; float 16, agent 42, vault 99). Remote `preflight` passed 13 checks, 13 ok at 13:45 UTC. After the 2026-12-26 live `npm run fund` runs and deployer top-up, the funded state was: router float `0.1184` ETH, deployer `0.011397854` ETH, vault `24.75` USDC, demo agent `10.50` USDC and `0.005245240` ETH. A live `passport-fetch` paid call with buyer spend limits at 16:32 UTC on 2026-12-26 then took the state to: router float `0.111926159` ETH, vault `24.50` USDC, demo agent `10.25` USDC and `0.005238327` ETH, deployer `0.011397854` ETH. A fresh-browser dashboard run on 2026-12-26 at 16:34 UTC (`/api/premium/asset-report`, invoice `0xfc4fccd7…2d1ef1`, receipt `served`, `/verify` paid and unpaid states checked) then took the state to: router float `0.105452318` ETH, vault `24.25` USDC, demo agent `10.00` USDC and `0.005231398` ETH. Remote `preflight` at 2026-12-26 16:37 UTC passed 13 checks, 13 ok: 12 funded demo runs possible then (cap left 12 today, 1/13 used; float covered 15 runs; agent 40; vault 97). A float top-up with `npm run fund -- --float 0.116` at 17:35 UTC on 2026-12-26 then moved `0.010547` ETH from the deployer into the router: router float `0.116` ETH (covers 17 runs), deployer `0.000849718` ETH, vault `24.25` USDC, demo agent `10.00` USDC and `0.005231398` ETH. Later on 2026-12-26 an OpenFaucet proof-of-work claim of `0.05` ETH topped up the deployer (tx `0x5c506f93…`, block `341290934`), and `npm run fund -- --float 0.165` moved `0.049` ETH from the deployer into the router in `fundGas()` tx `0xeaf2ff11…` (block `341290989`): router float `0.165` ETH (covers 24 runs), deployer `0.001849258` ETH, vault `24.25` USDC, demo agent `10.00` USDC and `0.005231398` ETH. Then on 2026-12-26 evening UTC (19:44-20:11 UTC) four OpenFaucet proof-of-work claims of `0.05` ETH each went to the deployer (txs `0xa38e2cdd…` block `341298097`, `0x0ddc2f26…` block `341304805`, `0x818cd4d5…` block `341304849`, `0x848b63b6…` block `341317528`), and two `npm run fund` runs moved `0.15` ETH (`0xc04f587c…`, block `341312054`) and `0.025` ETH (`0xc6299c2f…`, block `341317614`) from the deployer into the router: router float `0.34` ETH (covers 51 runs, the full daily-cap ceiling to the deadline), deployer `0.026848346` ETH, vault `24.25` USDC, demo agent `10.00` USDC and `0.005231398` ETH. Remote `doctor` and `preflight` at 20:11 UTC passed 11/11 and 13/13; 12 funded demo runs are possible now (cap left 12 today; float 51, agent 40, vault 97). See the final state section in [`docs/cost-latency.md`](docs/cost-latency.md).

## Trust model

Full trust model and limits: [security note](docs/security.md).

- **The Stellar contract decides what is paid (passport scheme).** The seller reads `is_paid(invoiceId)` and `get_payment(invoiceId)` from `PassportSettlement` and checks that the seller and amount7 match the invoice. The `PAYMENT-SIGNATURE` header is only a hint; the seller never serves on a header alone. For the standard `exact` scheme the seller instead relies on the x402 facilitator's `/verify` and `/settle` responses (`https://x402.org/facilitator`); funds move directly to the seller on Stellar, so those payments are outside `PassportSettlement` and `/verify`.
- **The router builds the message.** The agent sends only `(invoiceId, stellarSeller, amount6)`. It cannot choose the destination contract, peer, options or message layout.
- **LayerZero peer check is the gate.** On Stellar, only the configured router peer on the configured source EID `40231` can call `__lz_receive` (the OApp checks executor auth, origin and peer, and clears the payload from EndpointV2). The payload hash on EndpointV2 was matched against the LayerZero proof hash on manual retries.
- **Fail closed and atomic.** Any failed check reverts. A failed `lz_receive` moves no partial funds; the message stays undelivered and retryable. `pay()` marks `used[invoiceId]` before the transfer and sends in the same transaction.
- **Single use.** `used[invoiceId]` blocks a second `pay()` on Arbitrum (`InvoiceUsed`). `payment[invoiceId]` blocks a second settlement on Stellar (`AlreadyPaid`). A settlement checks the per-invoice cap (default 1 USDC, owner max 10 USDC), the seller and the amount.
- **Operator-funded liquidity.** The Stellar vault is funded with test USDC from the operator (target 10 USDC, floor 5). The router ETH float that pays LayerZero fees is also funded by the operator (target 0.01 ETH, floor 0.005). The seller and the settlement owner are the same Stellar account in this deployment.
- **Owner powers (v2: 2-of-2 multisig).** The v2 router owner is `PassportOwnerMultisig` `0xdc4cef…` with fixed owners `0x30d1…` (deployer) and `0xb8F9…` (owner 2) and threshold 2. Any owner action (`refund`, `setPeer`, `setOptions`, `pause`/`unpause`, `withdrawGas`, `withdrawUSDC`) needs a proposal, a confirmation from the other owner, and execution. There is no timelock and no owner replacement/removal function; losing both owner keys would lock owner actions. The Stellar seller/settlement-owner account needs 2 signatures (master key + owner 2 signer, thresholds low 1 / medium 2 / high 2) for owner and account actions. These are still trusted operator powers, now split across two keys. The old v1 router's owner was a single deployer key; that router is drained and historical.
- **Refunds (v2).** `PassportRouter.refund(invoiceId)` is owner-only through the multisig. It uses the on-chain `payments[invoiceId]` record (`payer`, `amount6`, `refunded`), returns exactly that amount to that payer, and marks `refunded = true`; `used[invoiceId]` stays true. There is no automatic refund and no escrow release timeout. The contract does not read Stellar; the operator script `npm run refund` refuses when `is_paid` is true or LayerZero Scan reports the message delivered, and a refunded invoice must not be served or retried. A refund returns USDC but not the LayerZero fee already spent. The v1 router has no refund function and no payment records.
- **No audit, no mainnet.** The contracts, scripts and app have not been audited.

## Honest limits

- **Testnet only.** Arbitrum Sepolia and Stellar testnet with test USDC. Fees, latencies and balances are testnet observations and do not predict mainnet costs.
- **Two payment schemes, still a testnet demo.** The `402` response has the x402 v2 shape with two `accepts`: the custom cross-chain `passport` scheme and the standard Stellar `exact` scheme. A standard x402 client can pay the `exact` option (live-tested with `@x402/fetch` + `@x402/stellar` on `/api/premium/asset-report`); cross-chain `passport` payments still need the included `passportFetch` client or compatible code. The exact option is testnet-only (`stellar:testnet`, `https://x402.org/facilitator`, fees sponsored via `areFeesSponsored: true`), depends on that facilitator being available, and does not give the buyer a Stellar-settlement refund path. The paid resources here are `/api/premium/asset-report`, `/api/premium/account-summary` and `/api/premium/latest-ledger`, served by the included `withPassport` middleware.
- **Operator-run, not trustless.** The vault and the ETH float are operator-funded. The multisig owner has pause, peer, options, withdrawal, refund and cap powers, and the Stellar owner account needs both keys. The operator also pays the LayerZero delivery fee and, on a manual retry, the Stellar fee. Standard `exact` payments are direct buyer-to-seller Stellar USDC transfers, with the facilitator handling verification/settlement and sponsoring network fees.
- **Stellar testnet fee surges break automatic delivery.** On Dec 22, 2026 the Stellar testnet fee surge made the LayerZero executor simulation fail at the 2M, 100M, 200M and 350M gas options (`Gas limit exceeded: simulated … stroops > profiled … stroops`). Each failed delivery left the invoice `proof_received` and its 0.25 USDC in the router until the owner manually called `lz_receive` (four manual retries: 7.52, 14.46, 20.38 and 23.78 XLM in Stellar fees). For v1 the owner raised the option to 700M gas (LayerZero fee about 0.00647 ETH per payment) and topped up the float with faucet ETH. The v2 router lowers the option to 200M gas: the 2026-12-27 v2 payment settled in 26 s with a `0.00185482` ETH LayerZero fee and no fee surge. The four real retries during the Dec 22 surge were done by hand with the Stellar CLI; [`scripts/retry-lz.ts`](scripts/retry-lz.ts) (`npm run retry-lz -- --invoice <invoiceId>` or `--tx <arbTxHash>`) does the same verification and `lz_receive` call in one command, and the hosted server retry/background sweep uses the dedicated executor. A stuck invoice can be settled by the owner (now needing both Stellar owner keys for `lz_receive`/owner actions) or by the server retry executor, with XLM for the fee. The background sweep and retry executor stayed configured and healthy after the v2 redeploy (`/api/health`, remote doctor/preflight), but a real stuck delivery with the dedicated executor has only been proven on v1 so far. The script is tested on delivered messages and in a local simulation (mock Scan API and stub `stellar` CLI); it has not yet delivered a real new stuck testnet message.
- **Contract verification is partial.** The v2 `PassportSettlement` (`CDKD4VA…`) has a StellarExpert validation record with `status: verified` from the StellarExpert build workflow (source repo `abrcrmb/passport402`, commit `611f731…`, path `contracts-stellar`); its WASM metadata has SEP-55 `source_repo` and SEP-58 `cliver`/`rsver`/`rssdkver`, with no Docker `bldimg` digest. The v2 `PassportRouter` (`0x0fd2…`) and `PassportOwnerMultisig` (`0xdc4c…`) are not yet verified on Sourcify or Arbiscan; their source and Forge tests are in the repo. The v1 router was Sourcify-verified; the v1 settlement had no metadata or validation record and is historical (details in the verification section above and in `docs/evidence.md`).
- **Not all planned tooling exists.** There is no `scripts/build-options.ts` helper and no `npm run demo` one-command script in this repository yet. Tests are run with `npm test` (Vitest, 161 tests in 17 files in `packages/sdk`, `apps/web` and `scripts`), `forge test` (30 tests in 2 suites), `npm run typecheck` and `npm run build`; the GitHub Actions workflows run on pushes to `main` and on pull requests: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs `npm test`, `npm run typecheck` and `npm run build` on Node 22; [`.github/workflows/contracts.yml`](.github/workflows/contracts.yml) runs `forge fmt --check`, `forge test`, `cargo fmt -p passport-settlement --check` and `cargo test -p passport-settlement` (Rust 1.101.0). [`.github/workflows/release.yml`](.github/workflows/release.yml) builds tagged releases with the StellarExpert soroban-build-workflow. CI does not run the testnet checks.
- **No stretch features.** Batching, a no-change proxy, CCTP refill, Ethereum Sepolia as a second EVM chain, and gasless permits are not built. One message carries one invoice. The app uses a single Next.js process and a local SQLite file.
- **Hosted demo limits.** The hosted demo button runs one flow at a time with a 20 s cooldown, `DEMO_DAILY_RUNS` runs per UTC day in total (default 100; the live host sets 13; 13 runs cost about 0.0241 ETH at the v2 200M option (0.0018548 ETH each) and 3.25 USDC, see [`docs/evidence.md`](docs/evidence.md), and the current balances fund about 175 runs before the float floor, with 12 left by today's cap at 1/13 used on 2026-12-27) and `DEMO_IP_DAILY_RUNS` runs per client address (default 3; only a hash is stored). The client address comes from the edge-set `X-Real-IP` header (Railway overwrites it and `X-Forwarded-For` on every public request), with `X-Forwarded-For` only as a fallback. The host name comes from `PUBLIC_URL` (not the `Host` header), and a hosted demo POST must carry the matching `Origin` header. It pauses when the agent has less than 0.25 USDC or no ETH, when the float falls below 0.005 ETH or when the vault holds less than 0.25 USDC. The seller API prunes unpaid invoice rows older than 15 minutes and returns `429` when more than 60 new invoices are created in 60 seconds. A LayerZero delivery failure does not pause the button: the run reports the failure. If the client times out while the payment is proven, the server tries one retry and shows a pending state with the receipt Retry delivery button. While the server process runs, a bounded background sweep also retries recent `proof_received` invoices when nobody is on the page: at most 2 invoices per sweep, 5 attempts per invoice, 45 s between attempts, only invoices proven in the last 15 minutes. It uses the same dedicated retry executor, skips when `STELLAR_RETRY_SECRET` is absent, and stops on served, invalid, unpaid or missing config. Before each sweep it checks the retry spend guard; when the guard blocks (low balance, reserve, daily caps or a balance read error), the sweep is skipped, the status records `skipped: "budget"` with the reason, and no `lz_receive` is sent. Set `BACKGROUND_RETRY=0` to disable it.
- **The vault drops with each demo run.** Every settled payment moves 0.25 USDC out of the vault. `npm run doctor` warns below 10 USDC and fails below 5 USDC. `npm run fund` tops the vault back up to 10 USDC by default; `npm run fund -- --vault <USDC>` sets a higher target (minimum 5 USDC, up to 7 decimals). It moved 2.25 USDC on 2026-12-22 (Stellar tx [`02abca79…`](https://stellar.expert/explorer/testnet/tx/02abca7946c4533c6a8b8d56fb9cc07f398339f17f1a6392c9ded97ffe6e7da7), vault 7.75 -> 10 USDC) and 0.25 USDC after the clean-clone e2e run (Stellar tx [`b6df8ec8…`](https://stellar.expert/explorer/testnet/tx/b6df8ec83203d1c4c59c62271330bd5138e12138b181d48f980396ff22871f52), vault 9.75 -> 10 USDC). On 2026-12-25 the owner moved 5.5 USDC into the vault (Stellar tx [`7e84c23a…`](https://stellar.expert/explorer/testnet/tx/7e84c23a5a14c13c38930daab5494b7f0068aa25220771a277408ede05e3da66), vault 9.5 -> 15 USDC); after the 2026-12-25 judging rehearsal and the latest-ledger paid call it held 12.00 USDC. On 2026-12-25 the owner also moved 13 USDC into the vault (Stellar tx [`ee8229dd…`](https://stellar.expert/explorer/testnet/tx/ee8229dd983c7c8324d75274984b591c9301d8de4a1acf99113e1d43c4dacb23), vault 12.00 -> 25.00 USDC). After the 2026-12-26 dashboard run it held 24.25 USDC. In the v2 migration on 2026-12-27 the old vault's 24.00 USDC was moved to the new settlement (`fund(240000000)`), and after the v2 gate run it holds 23.75 USDC. The daily cap (13 runs per UTC day, 1/13 used on 2026-12-27) is now the tighter limit, and the float `0.3298165` ETH covers about 175 passport runs at the 200M option.
- **Buyer spend limits are client-side.** `passport-fetch` checks `--max-price`, `--seller`, `--router` and `--daily-budget` before it pays. The contracts do not enforce these buyer choices, and another client or ledger can spend separately. The daily ledger is a local file keyed by UTC day (default `~/.passport402/buyer-spend.json`).
- **Observed latency.** The cross-chain `passport` path still waits for LayerZero delivery: 26 s in the v2 gate run, 27-49 s in normal v1 runs; during the Dec 22 surge, failed deliveries took up to 180 s to time out at the client (`passportFetch` default) and then needed a retry. The standard `exact` path has no LayerZero wait: in the live test the Stellar settlement closed at 15:09:00Z and the paid body was fetched at 15:09:01.526Z. The seller caps a paid request at 300 s (`maxTimeoutSeconds`).

## Run it locally

### Judge quick path (no keys needed)

These steps need only Node `>= 22.12` and npm. They use the deployed testnet contracts and the hosted seller.

```bash
git clone https://github.com/abrcrmb/passport402.git
cd passport402
npm install
npm test                                        # 17 files, 161 tests
npm run typecheck
npm run doctor -- --remote https://passport402.up.railway.app   # 11 checks, no keys
npm run preflight -- --remote https://passport402.up.railway.app # 13 checks, no keys
```

Then open https://passport402.up.railway.app and click the "Run paid request" button. It pays on testnet and shows the three explorer links with no wallet.

`npm run doctor` without `--remote` and `npm run e2e` need a testnet key (`DEMO_AGENT_PRIVATE_KEY` in `.env`, see below). Without a key, local doctor fails the `demo agent` check and `e2e` stops with `DEMO_AGENT_PRIVATE_KEY is not set.` `e2e` makes a real testnet payment: 0.25 test USDC from the demo agent plus the LayerZero fee from the router float (about 0.00185 ETH at the current 200M gas option). This path was run from a clean clone on 2026-12-22; the results are in [`docs/evidence.md`](docs/evidence.md).

### Quick top-ups between judge sessions

Use `npm run fund -- --float <ETH> --vault <USDC>` from a machine with the operator testnet keys in `.env` (`DEPLOYER_PRIVATE_KEY`, `STELLAR_DEPLOY_SECRET`, `DEMO_AGENT_PRIVATE_KEY`). The script tops the router ETH float up to `--float` from the deployer wallet, and moves Stellar test USDC from the owner into the settlement vault up to `--vault`. It also checks or creates the seller USDC trustline and reports the demo agent balances.

Targets must be at least the minimums: `0.005` ETH for the router float and `5` USDC for the vault. Defaults are `0.01` ETH and `10` USDC. `--float` accepts up to 18 decimal places; `--vault` accepts up to 7. `fund` does not change the daily demo cap.

```bash
npm run preflight -- --remote https://passport402.up.railway.app   # check the runway first (no keys)
npm run fund                                                       # defaults: float 0.01 ETH, vault 10 USDC; exit 1 if the float ends below target
npm run fund -- --float 0.02 --vault 25                            # higher targets for a judge session
npm run doctor -- --remote https://passport402.up.railway.app      # check the result (no keys)
npm run fund -- --help                                             # show options
```

If the float ends below the requested `--float` target (for example when the deployer lacks ETH to top it up), `fund` prints a warning and exits non-zero. If the float is below `0.005` ETH and the deployer cannot reach the minimum, `fund` fails with faucet links. If the owner has less USDC than the vault deficit, `fund` swaps test XLM to USDC on the Stellar DEX first. Testnet only.

### Full local setup

Requirements for the full setup: Node `>= 22.12`, npm, Foundry (`forge`, `cast`), Rust `1.101.0` with target `wasm32v1-none` (pinned in `contracts-stellar/rust-toolchain.toml`), the Stellar CLI (`stellar`), and an Arbitrum Sepolia RPC. The v2 release build used Node 24.22.1, Foundry 1.5.1-stable, Rust `1.101.0`, Stellar CLI `30.1.0`, Solidity 0.8.24, `@stellar/stellar-sdk` 17.4.x, viem 2.x, zod 3.x, Next.js 16.5.3, React 19.3.1, `@x402/core`/`@x402/fetch`/`@x402/stellar` 2.35.0.

```bash
npm install

# Contracts and deploy (testnet only; needs the env vars named below)
npm run build:evm
npm run build:stellar
npm run deploy-multisig                          # 2-of-2 owner multisig; needs MULTISIG_OWNER_2
npm run deploy:evm                               # set ROUTER_OWNER=<multisig> to deploy owned by it
npm run deploy:stellar -- --wasm <release.wasm> # or omit --wasm to build locally
npm run set-peers
npm run fund                                     # defaults: float 0.01 ETH, vault 10 USDC
npm run fund -- --float 0.02 --vault 25          # optional higher targets (minimums: 0.005 ETH, 5 USDC)

# Seller app (Next.js) on http://localhost:3000
npm run dev
npm run build

# Checks and evidence
npm test
npm run typecheck
npm run doctor                                   # local health checks (needs DEMO_AGENT_PRIVATE_KEY)
npm run doctor -- --remote https://passport402.up.railway.app   # hosted health checks (no key needed)
npm run preflight -- --remote https://passport402.up.railway.app # hosted judging runway (no key needed)
npm run e2e -- --url https://passport402.up.railway.app          # full testnet flow (needs DEMO_AGENT_PRIVATE_KEY and test funds; appends evidence)
npm run retry-lz -- --invoice <invoiceId>        # deliver a stuck LayerZero message (or --tx <arbTxHash>)
npm run refund -- --invoice <invoiceId> --tx <arbTxHash>  # refund an undelivered v2 payment (multisig)
npm run multisig:stellar -- --dry-run             # show Stellar owner 2-signature plan; --apply to submit
npm run gate:pay                                 # day-2 gate payment
npm run passport-fetch -- <paid-api-url>         # SDK client CLI (passport scheme)
npm run x402-fetch -- <paid-api-url>             # standard x402 Stellar client (needs X402_CLIENT_SECRET)
```

Environment variables (names only; never commit values; copy `.env.example` to `.env` and fill in testnet values):

- `DEMO_AGENT_PRIVATE_KEY` (Arbitrum Sepolia key for the demo agent; needed by `doctor`, `e2e`, `fund`, `gate:pay` and the web app)
- `DEPLOYER_PRIVATE_KEY` (Arbitrum Sepolia key of the router owner/deployer; needed by deploy, `set-peers`, `fund` and web3 owner actions)
- `STELLAR_DEPLOY_SECRET` (Stellar secret of the settlement owner/seller, key 1; needed by deploy, `fund`, owner actions and `npm run retry-lz`; not needed by the hosted web server. After the v2 multisig setup, medium/high-threshold owner actions also need `STELLAR_OWNER2_SECRET`)
- `STELLAR_OWNER2_SECRET` (Stellar secret of owner 2 / the seller account's second signer; needed with `STELLAR_DEPLOY_SECRET` for owner actions, `set-peers`, `fund`, `retry-lz` and `deploy-stellar`; also acts as the demo `exact` buyer when `X402_CLIENT_SECRET` is set to it)
- `OWNER2_PRIVATE_KEY` (Arbitrum Sepolia key of EVM multisig owner 2; needed to confirm multisig proposals such as refunds. Owner 2 needs a small amount of test ETH for gas)
- `MULTISIG_OWNER_2` (public EVM address of owner 2; needed by `deploy-multisig`)
- `STELLAR_RETRY_SECRET` (Stellar secret of the dedicated retry executor account; used only by the web server for `lz_receive` retries. The account needs a small XLM balance and has no owner powers. See [Set up the hosted retry executor](#set-up-the-hosted-retry-executor))
- `X402_FACILITATOR_URL` (optional; defaults to `https://x402.org/facilitator`)
- `X402_CLIENT_SECRET` (Stellar testnet secret for the `npm run x402-fetch` demo client; testnet only, never committed)
- `ARBITRUM_RPC_URL`, `STELLAR_RPC_URL` (optional overrides)
- `OPERATOR_STELLAR_SECRET` (optional separate seller/operator Stellar key for `fund`)
- `DATA_DIR` (SQLite directory; defaults to `./data`), `PORT`, `PUBLIC_URL`, `E2E_TIMEOUT_MS` (default `180000`)
- `HOSTED_DEMO=1`, `DEMO_DAILY_RUNS`, `DEMO_IP_DAILY_RUNS` (hosted demo button settings; see `Dockerfile` and `railway.json`)
- `BACKGROUND_RETRY` (default on; set `0` to disable the background retry sweep), `BACKGROUND_RETRY_INTERVAL_MS` (default `60000`, minimum `15000`)
- `RETRY_MAX_FEE_XLM` (per-retry fee cap, default `2`), `RETRY_RESERVE_XLM` (executor XLM reserve, default `5`), `RETRY_DAILY_SPEND_XLM` (daily XLM cap, default `5`), `RETRY_DAILY_ATTEMPTS` (daily sent-attempt cap, default `20`; reset at 00:00 UTC)
- `OPERATOR_TOKEN` (server-only password for the protected `/operator` view; username `operator`. The view and its retry API return 503 when unset. Use a long random value.)

`npm run doctor` thresholds (AGENTS.md fixed numbers): router float fails below 0.005 ETH and warns below 0.01 ETH; vault fails below 5 USDC and warns below 10 USDC. Local `doctor` needs `DEMO_AGENT_PRIVATE_KEY`; `doctor -- --remote <url>` needs no keys. `e2e` needs the seller to be healthy, `DEMO_AGENT_PRIVATE_KEY` and test funds.

### Recover a stuck LayerZero message

`npm run retry-lz -- --invoice <invoiceId>` (or `--tx <arbTxHash>`) delivers an Arbitrum payment whose LayerZero message did not arrive (for example after a Stellar fee surge). With `--invoice`, the script looks up the invoice in the local seller database (`data/passport.db`; set `DATA_DIR` for another database) and uses its `lzGuid` (Scan `/v1/messages/guid/<guid>`) or `baseTx` (Scan `/v1/messages/tx/<hash>`). With `--tx`, it uses the transaction hash directly. The script:

1. reads the message from LayerZero Scan and stops if it is already `DELIVERED` (add `--force` to re-check it),
2. checks that the origin is `PassportRouter` on EID `40231` with the settlement peer on EID `40600`, and decodes the payload with the SDK codec,
3. compares the Scan DVN proof hash with `inbound_payload_hash` on Stellar EndpointV2 for that nonce; no match means no send,
4. simulates `lz_receive` from the settlement owner, then sends it,
5. waits for `is_paid`, prints the Stellar link and appends a line to `docs/evidence.md` (`--no-record` skips this).

Add `--dry-run` to stop after step 3. After the v2 multisig setup the signer needs both owner keys: set `STELLAR_DEPLOY_SECRET` and `STELLAR_OWNER2_SECRET` (the script passes the second key with `--sign-with-key`) and XLM for the fee. The script never prints a secret. `--scan-api`, `--horizon-url` and `LZ_SCAN_API_URL` / `HORIZON_URL` exist for local tests.

**Server retry and receipt button (no second payment).** The web app has two server-side retry paths for an invoice whose status is `proof_received`:

- When a hosted demo run times out after 120 s, `POST /api/demo/run` checks LayerZero Scan and EndpointV2 `inbound_payload_hash` for the invoice's `baseTx`, sends `lz_receive` from the dedicated retry executor if the message is verified, waits for `is_paid`, then calls the seller API with the same payment proof and returns the report. If delivery or serving cannot finish, the response has `pending: true` and the dashboard shows a delivery-delayed panel with the receipt and explorer links instead of a raw error.
- The receipt page shows a **Retry delivery** button for a `proof_received` invoice. It posts to `POST /api/passport/receipt/<invoiceId>/retry`, which runs the same verify -> `lz_receive` -> `is_paid` -> serve steps. A served invoice returns `already_paid`; an unpaid or unknown invoice is not sent.

Both paths are in `apps/web/lib/retry-delivery.ts` and use the Stellar SDK directly (no `stellar` CLI on the host). They need `STELLAR_RETRY_SECRET` in the server environment (a dedicated testnet executor key with limited XLM, server secret, never sent to the browser). The hosted server does not hold the settlement owner key. The executor has no owner powers: the OApp `lz_receive` requires only the executor's own auth and the configured peer check, so the executor can only deliver verified Passport 402 messages. If the server is compromised, the direct loss is limited to the executor's XLM balance. The `lz_receive` fee bid is `max(100 stroops, sorobanInclusionFee.max)` from RPC fee stats. The retry spend guard (`apps/web/lib/retry-guard.ts`) caps each retry fee (`RETRY_MAX_FEE_XLM`, default 2 XLM), keeps an executor reserve (`RETRY_RESERVE_XLM`, default 5 XLM), and limits daily retries (`RETRY_DAILY_SPEND_XLM` default 5 XLM, `RETRY_DAILY_ATTEMPTS` default 20, reset at 00:00 UTC). The guard fails closed when the key is missing or invalid or the Horizon balance cannot be read; a blocked retry returns reason `budget_limited`. The guard reserves the fee bid before `sendTransaction`, and the last retry note records the result. If the key is not set, the routes return a clear "server retry is not configured" message and `npm run retry-lz` with the owner key remains the manual fallback. The retry executor XLM balance appears in `/api/health` and on the dashboard; remote `doctor` warns below 5 XLM.

### Operator view

`/operator` is a protected view for the operator. It shows a **Retry safety** panel (spend guard state, max fee per retry, daily spend and attempts used, executor reserve, background sweep settings and last sweep), then lists every `proof_received` invoice, oldest first, with its last retry source, reason and message, plus a **Retry delivery** action and links to the receipt and explorers. Retries call the same server retry module with the dedicated retry executor (`STELLAR_RETRY_SECRET`); no second payment is made on Arbitrum. A real-browser smoke test of the list, safety panel, busy state, message and refreshed last retry note is in [`docs/evidence.md`](docs/evidence.md) with screenshot [`docs/operator-smoke.png`](docs/operator-smoke.png).

The view and `POST /api/operator/retry/<invoiceId>` use HTTP Basic auth: username `operator`, password from the server-only `OPERATOR_TOKEN` env value. When `OPERATOR_TOKEN` is unset, both return HTTP 503 and no data. A missing or wrong credential returns HTTP 401 with a Basic challenge. The route also rejects cross-origin POSTs. Last retry notes are stored in the SQLite `kv` table for each invoice and are updated by background, demo timeout, receipt and operator retries. Set `OPERATOR_TOKEN` to a long random value in `.env` locally or in the Railway service variables on the host, then restart or redeploy. The hosted web service has an `OPERATOR_TOKEN` set in its Railway variables.

### Set up the hosted retry executor

The hosted retry executor is a separate Stellar testnet account. It is not the owner or seller, holds no USDC and has no contract powers. It only pays XLM for `lz_receive` retries. It started with 25 XLM and held 24.9148330 XLM on 2026-12-26. With normal retries around 0.0176 XLM, 25 XLM covers about 1,400 retries; at the Dec 22 peak surge fee of 23.78 XLM it covers about one retry. Top it up in small amounts when needed.

1. Generate a new keypair and save the secret as `STELLAR_RETRY_SECRET` without printing it:

   ```bash
   set -a; . ./.env.local; set +a
   node --input-type=module <<'NODE'
   import { Keypair } from "@stellar/stellar-sdk";
   import fs from "node:fs";
   const kp = Keypair.random();
   fs.appendFileSync(".env.local", `\nSTELLAR_RETRY_SECRET=${kp.secret()}\n`);
   console.log("retry executor public key:", kp.publicKey());
   NODE
   ```

2. Create and fund the account with a small XLM amount (25 XLM here) from the settlement owner account. The owner pays the network fee for this transaction:

   ```bash
   set -a; . ./.env.local; set +a
   node --input-type=module <<'NODE'
   import { Horizon, Keypair, Networks, Operation, TransactionBuilder, BASE_FEE } from "@stellar/stellar-sdk";
   const owner = Keypair.fromSecret(process.env.STELLAR_DEPLOY_SECRET);
   const retry = Keypair.fromSecret(process.env.STELLAR_RETRY_SECRET);
   const server = new Horizon.Server("https://horizon-testnet.stellar.org");
   const account = await server.loadAccount(owner.publicKey());
   const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
     .addOperation(Operation.createAccount({ destination: retry.publicKey(), startingBalance: "25" }))
     .setTimeout(60)
     .build();
   tx.sign(owner);
   const result = await server.submitTransaction(tx);
   console.log("funded", retry.publicKey(), "Stellar tx", result.hash);
   NODE
   ```

3. Set the server environment. On Railway, add `STELLAR_RETRY_SECRET` to the web service variables and remove `STELLAR_DEPLOY_SECRET` from that service. For local server retries, put the same name in `.env.local`. Never commit the value or put it in docs. Redeploy the service.

4. Verify the account on Horizon: it holds the small XLM balance, has 0 subentries and one signer (itself). Check the settlement config: `owner` is still the seller account, not the executor. Then call `POST /api/passport/receipt/<servedInvoiceId>/retry` with the site `Origin`; a served invoice must return `{ ok: true, reason: "already_paid", status: "served" }`.

5. To top up, send XLM from the owner account to the executor address (same account, or `Operation.payment` with asset `Asset.native()`). To rotate, generate a new account, fund it, replace `STELLAR_RETRY_SECRET` on the server, redeploy and remove the old variable. If the executor runs out of XLM, server retries fail with a funding error; `npm run retry-lz` with the owner key remains the fallback.

**Test status.** Tested on testnet with delivered messages: `--tx` and `--invoice` (local seller DB) report `Already delivered` and the real Stellar link; `--force --dry-run` on a delivered tx stops at the cleared EndpointV2 hash. Tested with a local simulation (mock LayerZero Scan API plus a stub `stellar` CLI; the real payload, invoice and Stellar `is_paid` read were used): the full verify -> simulate -> send -> `is_paid` -> evidence path passed for `--invoice`, and a payload hash mismatch stopped with `Not sending` and exit 1. The local test is recorded in [`docs/evidence.md`](docs/evidence.md) and is labelled as a simulation. The CLI script has not delivered a real new stuck testnet message; the four real stuck deliveries on 2026-12-22 were done by hand before the script existed.

The server retry module delivered a real stuck testnet message: the old S5 message from Arb tx `0xbc14db0c99013c33abf5d6948819ba26bc11487a1ec33af79be9136ba94e871a` (nonce 1, 0.25 USDC) was settled by `lz_receive` signed by the owner in Stellar tx `1cd3740a20128d2c929888a78f73a1d943d0455b05faa9ab1ce41e9996684423` on 2026-12-25, and `is_paid` became true. That delivery used the owner key before the hosted retry moved to the dedicated executor. The hosted retry executor account `GBRD2R6C5RIMJGM5AFCZOBUFEVD5BBRF2DTMRJ2AZVLCG33G5YDDIU3J` was created and funded with 25 XLM on 2026-12-25. A controlled stuck-payment test then proved the hosted retry: the owner paused settlement, a hosted demo run paid on Arbitrum and timed out with `pending: true` (the server auto-retry returned `delivery_failed` while the contract was paused), the owner unpaused, and `POST /api/passport/receipt/<invoiceId>/retry` settled and served the same invoice with `lz_receive` signed by the retry executor in Stellar tx `28f8aa266ce2f1d9f74804c04b0b870c26d7a639bddb7ca802e60f9c417e1c91` (fee 0.0170334 XLM, source `GBRD2R6C…`). The receipt is `served` with the report payload. The same module returned `already_paid` for a delivered message and `invalid` (no send) for a mismatched expected invoice. The timeout auto-retry and the browser button were not triggered by a real fee surge. Unit tests in `apps/web/__tests__/retry-delivery.test.ts`, `apps/web/__tests__/demo-run-retry.test.ts` and `apps/web/__tests__/retry-route.test.ts` cover the timeout auto-retry, the receipt retry route (same-origin check, invalid id, served and pending results) and a simulated fee surge where the server must call `lz_receive` with an inclusion fee bid, a capped bid, a base-fee fallback, a payload hash mismatch and an already-paid invoice. A real-browser smoke test on a local seeded `proof_received` invoice rendered the dashboard delayed panel (with the pending `POST /api/demo/run` response intercepted in the browser, no real payment) and the receipt Retry delivery button. The button changed to `Retrying delivery…`, posted the retry route, and showed the server message `LayerZero Scan has no payment message for this transaction yet.` (`not_verified`); the receipt stayed `proof_received` with no payload. The live retry route on a served invoice returned `already_paid` and a wrong Origin returned 403. The bounded background retry sweep is covered by unit tests in `apps/web/__tests__/background-retry.test.ts`; it has not yet been triggered by a real delayed payment on the host. Details are in [`docs/evidence.md`](docs/evidence.md).

## Repository layout

- `contracts-evm/` - `PassportRouter`, `PassportOwnerMultisig` (Solidity, Foundry tests in `test/`)
- `contracts-stellar/` - `PassportSettlement` OApp (Rust, v0.2.0), `Makefile` for the release build, plus the day-1 spike crates
- `packages/sdk/` - shared codec, x402 challenge (passport + exact), standard x402 facilitator helpers, EVM and Stellar readers, seller middleware, SQLite store, client, `passport-fetch`
- `apps/web/` - dashboard, seller APIs (`asset-report`, `account-summary`, `latest-ledger`), receipt page/API, `/operator` view, demo agent, health route
- `scripts/` - `deploy-evm`, `deploy-multisig`, `deploy-stellar`, `set-peers`, `fund`, `gate-pay`, `doctor`, `preflight`, `e2e`, `retry-lz`, `refund`, `stellar-multisig`, `x402-client`
- `deployments/testnet.json` - public addresses, EIDs, options and demo amounts (no secrets)
- `docs/` - `evidence.md` (all testnet proofs), `spikes.md` (day-1 spikes and S5 notes), `cost-latency.md` (measured fees and latency), `seller-guide.md` (add a paid endpoint), `submission-checklist.md` (judging rehearsal and manual submission)
- `Dockerfile`, `railway.json` - hosted demo deployment

## Docs

- [`docs/evidence.md`](docs/evidence.md) - every testnet flow, transaction, fee and manual retry, with links.
- [`docs/security.md`](docs/security.md) - threat model, multisig governance, refunds, x402 facilitator trust and limits.
- [`docs/cost-latency.md`](docs/cost-latency.md) - measured cost and latency table and notes.
- [`docs/seller-guide.md`](docs/seller-guide.md) - how a seller adds a paid endpoint, uses the standard x402 Stellar option and tests it.
- [`docs/submission-checklist.md`](docs/submission-checklist.md) - final rehearsal results and the manual submission step.
- [`docs/spikes.md`](docs/spikes.md) - spike results, versions and the S5 fee-surge history.
- [`ARCHITECTURE.md`](ARCHITECTURE.md), [`PRD.md`](PRD.md), [`AGENTS.md`](AGENTS.md) - design, requirements and working agreement.
