# Security note

This note describes the trust model, owner powers and limits of Passport 402. It matches [`README.md`](../README.md). If the two disagree, fix this file.

## Scope: testnet only

- Passport 402 runs on Arbitrum Sepolia and Stellar testnet with test USDC. There are no real funds.
- It is not ready for mainnet. Fees, latencies and balances are testnet observations and do not predict mainnet costs.
- The contracts, scripts and app have not been audited.
- The payment scheme is a custom `passport` scheme in the x402 v2 shape. This is not "any x402 API works": the paid resource is `/api/premium/asset-report` served by the included seller middleware.
- The system is operator-run. It is not trustless and not non-custodial.

## What decides a payment

- **The Stellar contract decides what is paid.** The seller reads `is_paid(invoiceId)` and `get_payment(invoiceId)` from `PassportSettlement` and checks that the seller and amount match the invoice. It never serves on a header, a screenshot or an operator signature alone.
- **A `PAYMENT-SIGNATURE` proof is only a hint.** It carries the invoice ID and the Arbitrum tx hash. While the LayerZero message is in flight, the seller returns `202` with `Retry-After: 2`. Once settled, it returns `200`. A paid retry with the same proof returns the same cached body and makes no new payment. An unknown invoice gets `402`. A proof for an unpaid invoice gets `202` and a receipt that says `proof_received` with no payload; it is never served.
- **The router builds the message.** The agent passes only `(invoiceId, stellarSeller, amount6)`. The agent cannot choose the recipient contract, options, peer or message layout. The router builds the fixed packed message (`version=1`, `62 + seller_len` bytes).
- **LayerZero peer check is the gate.** On Stellar, only the configured router peer on source EID `40231` can reach `__lz_receive`. The OApp checks executor auth, origin and peer, and clears the payload from EndpointV2. Peer checks are set in both directions.
- **Fail closed and atomic.** Any failed check reverts. A failed `lzReceive` moves no partial funds; the message stays undelivered and retryable. `pay()` marks `used[invoiceId]` before the token transfer and sends in the same transaction.
- **Single use and caps.** `used[invoiceId]` blocks a second `pay()` on Arbitrum (`InvoiceUsed`). `payment[invoiceId]` blocks a second settlement on Stellar (`AlreadyPaid`). A settlement checks the per-invoice cap (default 1 USDC, owner max 10 USDC), the seller and the amount.
- **One invoice, one resource.** An invoice covers only the challenged URL, including the query string.

## Operator-funded vault and ETH float

- **Stellar vault.** `PassportSettlement` holds test USDC that the operator funded. Each settled payment pays the seller 0.25 USDC from this vault. The doctor passes at 10 USDC or more, warns below 10 USDC and fails below 5 USDC. `npm run fund` tops the vault up from the Stellar owner's USDC.
- **Router ETH float.** The router holds test ETH that the operator funded. It pays the LayerZero native fee for each message, so agents pay only USDC. The doctor passes at 0.01 ETH or more, warns below 0.01 ETH and fails below 0.005 ETH. The button pauses below 0.005 ETH. With the current 700,000,000 gas `lzReceive` option, the quote is about 0.00647384 ETH per payment. `PassportRouter.fundGas()` lets anyone add ETH to the float.
- **Operator also pays Stellar fees.** On the normal path the LayerZero executor pays the Stellar fee. On a manual `npm run retry-lz` retry, the settlement owner pays it. Manual retries during the Dec 22, 2026 fee surge cost 7.52, 14.46, 20.38 and 23.78 XLM. On a server retry (`POST /api/demo/run` timeout or the receipt **Retry delivery** button), a dedicated retry executor account (`GBRD2R6C5RIMJGM5AFCZOBUFEVD5BBRF2DTMRJ2AZVLCG33G5YDDIU3J`, key `STELLAR_RETRY_SECRET`) pays it. The hosted web server holds only that executor key, not the settlement owner key. The OApp `lz_receive` requires the executor's own auth plus the configured peer and EndpointV2 payload checks, so the executor can only deliver verified Passport 402 messages. It has no owner powers, holds no USDC and has no trustlines. Its 25 XLM balance limits direct loss if the server is compromised. `/api/health` and the dashboard show the executor XLM balance, and remote `doctor` warns below 5 XLM.
- **Hosted demo runs.** The hosted demo agent is funded by the operator with test USDC and test ETH. It is an Arbitrum-only key, held as a server secret and never sent to the browser. The server also holds the dedicated Stellar retry executor key (`STELLAR_RETRY_SECRET`) for LayerZero delivery retries; it does not hold the owner key. Demo runs are limited to one at a time, a 20 s cooldown, `DEMO_DAILY_RUNS` per UTC day and `DEMO_IP_DAILY_RUNS` per client address. The button pauses when the agent has less than 0.25 USDC or no ETH, when the router float is below 0.005 ETH, or when the vault holds less than 0.25 USDC. The seller API prunes unpaid invoice rows older than 15 minutes and answers `429` with `Retry-After: 10` when more than 60 new invoices are created in 60 seconds.

## Owner powers (trusted operator)

These are trusted operator powers. There is no governance, timelock or multi-sig.

- **Router owner** (`0x30d1e018A914Bd5cc635E4eDE91fc3fD1852F2b7`) can call `setPeer`, `setOptions`, `pause`/`unpause`, `withdrawGas` and `withdrawUSDC`.
- **Stellar settlement owner** (the seller account `GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26`) can call `set_peer`, `set_paused`, `set_max_invoice_amount` and `withdraw` from the vault.
- In this deployment the seller and the Stellar settlement owner are the same account. The operator key can pause the flow, change the peer or options, change the Stellar cap and withdraw funds held by the contracts.

## Refunds and recovery

- There is no automatic refund path. If delivery fails, the funds stay in the router. Recovery is by the owner: deliver the message with `npm run retry-lz -- --invoice <invoiceId>` (or `--tx <arbTxHash>`), which verifies the pending message against Stellar EndpointV2 and calls `lz_receive` from the settlement owner, or call `withdrawUSDC`.
- If a demo run times out with the invoice still `proof_received`, `POST /api/demo/run` tries the same `lz_receive` retry from the server with the dedicated retry executor, waits for `is_paid`, and serves the report with the same payment proof. If it cannot settle yet, the dashboard shows a delivery-delayed panel and the receipt page shows a **Retry delivery** button. The retry only uses the existing invoice and its payment transaction; it never pays on Arbitrum again. A LayerZero delivery failure does not pause the hosted button. While the server process runs, a bounded background sweep also retries recent `proof_received` invoices so a delayed payment can settle when nobody is on the page. One sweep runs at a time, at most 2 invoices per sweep, at most 5 attempts per invoice, at least 45 s between attempts, and only invoices proven in the last 15 minutes. It skips when `STELLAR_RETRY_SECRET` is absent and stops on served, invalid, unpaid or missing config. Before each sweep it checks the retry spend guard and skips the sweep when the guard blocks. Set `BACKGROUND_RETRY=0` to disable it.
- **Retry spend guard.** The dedicated retry executor key is the only key the hosted server holds for `lz_receive`. Before sending, the server caps the fee bid (`RETRY_MAX_FEE_XLM`, default 2 XLM), keeps an executor reserve (`RETRY_RESERVE_XLM`, default 5 XLM), and enforces daily limits (`RETRY_DAILY_SPEND_XLM` default 5 XLM, `RETRY_DAILY_ATTEMPTS` default 20; stored in SQLite `kv` under `retry_budget`, reset at 00:00 UTC). It fails closed when the key is missing or invalid or the Horizon balance cannot be read, and reserves the fee bid before `sendTransaction`. A blocked retry returns reason `budget_limited` and sends nothing. The guard snapshot and the last background sweep are visible in `/api/health`, the dashboard and `/operator`.
- The router holds USDC collected from paid attempts (`usdcCollected`). The owner can withdraw it.
- **Operator view.** `/operator` and `POST /api/operator/retry/<invoiceId>` require HTTP Basic auth with username `operator` and the server-only `OPERATOR_TOKEN` value. The proxy returns 401 for missing or wrong credentials and 503 when the token is not set, before any page or handler runs. The retry route checks auth again and rejects cross-origin POSTs. The action uses the same dedicated retry executor and never pays on Arbitrum again. Last retry notes (source, reason, message, time) are stored in SQLite for the view.

## Stellar testnet fee surges

On Dec 22, 2026 a Stellar testnet fee surge made the LayerZero executor simulation fail at the 2M, 100M, 200M and 350M gas options. Each failed delivery left the invoice in `proof_received` and its 0.25 USDC in the router until the owner called `lz_receive` by hand. The owner raised the option to 700M gas, which raised the LayerZero fee to about 0.00647 ETH per payment. A stuck invoice can always be settled by the owner, but that needs the owner key and XLM for the fee. The hosted server now performs the same retry after a timeout or from the receipt button using the dedicated retry executor key (`STELLAR_RETRY_SECRET`) and an RPC-based inclusion fee bid; `npm run retry-lz` with the owner key remains the manual fallback.

## What is not protected or not done

- **No audit.** The contracts, scripts and app have not been reviewed by a third party.
- **Partial contract verification.** `PassportRouter` is verified on Sourcify (exact match). `PassportSettlement` is not source-verified: explorer and registry routes checked on 2026-12-26 could not verify it because the deployed WASM records only `rsver` and `rssdkver` (no `cliver`, SEP-58 build metadata or SEP-55 `source_repo`); attempts and blockers are in [`evidence.md`](evidence.md). The WASM fetched from Stellar testnet RPC for the settlement contract is 55,273 bytes, sha256 `550f9dac70c7fa215a746b8b95db19baea7e936ab952439f8a4c742a7f7863e6`; source that matches this hash was not published. A reproducible-build recipe with the exact toolchain and commands is in [`README.md`](../README.md#rebuild-passportsettlement-and-compare-the-hash); it lets you rebuild the WASM and compare the hash, but it is not a source verification. The recipe was run on 2026-12-26 from a fresh clone of commit `6f29d4b` (Rust `1.91.0`, target `wasm32v1-none`, Node `24.22.1`): the rebuilt WASM was 55,273 bytes with sha256 `550f9dac70c7fa215a746b8b95db19baea7e936ab952439f8a4c742a7f7863e6`, byte-identical (`cmp`) to the WASM fetched from Stellar testnet RPC for the settlement contract.
- **Single operator.** One operator funds the vault and float, runs the hosted seller and holds the owner keys. A hosted seller is also a single Next.js process with a local SQLite file, so its availability and invoice records depend on that host and disk.
- **No stretch features.** Batching, a no-change proxy, CCTP refill, Ethereum Sepolia as a second chain and gasless permits are not built. One message carries one invoice.
- **Not mainnet ready.** Do not send real funds or reuse these keys on mainnet.

## Evidence

Proof transactions, fees and latencies are in [`docs/evidence.md`](evidence.md) and [`docs/cost-latency.md`](cost-latency.md). Addresses and honest limits are in [`README.md`](../README.md).
