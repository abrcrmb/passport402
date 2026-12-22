# Passport 402 — Project Structure

**Status:** Target layout for day 1. Create folders only when work starts in them.
**Rule:** follow this tree. If a change needs a new folder or a new top-level tool, ask the human first.

---

## 1. Repository tree

```
passport402/
├── AGENTS.md                      # working agreement for coding agents (source of truth)
├── CLAUDE.md                      # same agreement for Claude Code (kept in sync)
├── PRD.md                         # product requirements
├── ARCHITECTURE.md                # full architecture
├── ARCHITECTURE_ESSENTIALS.md     # short outline agents read first
├── project_structure.md           # this file
├── README.md                      # judge-facing: what, who, how to run, evidence, limits
├── LICENSE                        # MIT
├── package.json                   # npm workspaces + root scripts
├── package-lock.json
├── Dockerfile                     # single Node host image with /data volume
├── .dockerignore
├── railway.json                   # Railway Dockerfile deploy config
├── .env.example                   # names + safe defaults, no secrets
├── .gitignore                     # .env, data/, node_modules/, .next/, out/, cache/, target/
│
├── contracts-evm/                 # Foundry project (Arbitrum Sepolia)
│   ├── foundry.toml
│   ├── remappings.txt
│   ├── src/
│   │   ├── PassportRouter.sol
│   │   └── interfaces/
│   │       ├── ILayerZeroEndpointV2.sol
│   │       └── IUSDC.sol            # or use OpenZeppelin IERC20
│   ├── test/
│   │   ├── PassportRouter.t.sol
│   │   └── mocks/
│   │       ├── MockEndpointV2.sol
│   │       └── MockUSDC.sol
│   ├── script/
│   │   ├── Deploy.s.sol
│   │   └── Configure.s.sol          # setPeer / setOptions (or done by scripts/set-peers.ts)
│   └── lib/                         # forge-std, openzeppelin-contracts (git submodules or forge install)
│
├── contracts-stellar/             # Cargo workspace (testnet)
│   ├── Cargo.toml                   # workspace members: passport-settlement
│   ├── Cargo.lock
│   ├── rust-toolchain.toml
│   └── passport-settlement/         # LayerZero OApp crate
│       ├── Cargo.toml               # LayerZero Stellar crates; SDK pinned by them (record version)
│       └── src/
│           ├── lib.rs               # contract, OApp macros, __lz_receive, owner fns, views
│           ├── types.rs             # Config, Payment, DataKey, errors-as-types
│           ├── errors.rs            # Error enum (#[contracterror])
│           ├── codec.rs             # decode message (fixed layout)
│           └── test.rs              # unit tests + golden vector test
│
├── packages/
│   └── sdk/                         # @passport402/sdk
│       ├── package.json             # bin: passport-fetch
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts
│           ├── deployment.ts        # load deployments/testnet.json (no secrets)
│           ├── codec.ts             # encode/decode message (big-endian)
│           ├── codec.golden.json    # shared golden vector (Solidity + Rust + TS)
│           ├── challenge.ts         # x402 v2 PAYMENT-REQUIRED / PAYMENT-SIGNATURE encode/decode
│           ├── seller.ts            # withPassport(handler, opts)
│           ├── client.ts            # passportFetch(url, opts)
│           ├── evm.ts               # viem: approve, pay, used(), quotePay(), ethFloat()
│           ├── stellar.ts           # isPaid, getPayment, vaultBalance, readConfig
│           ├── db.ts                # SQLite schema + queries (server only)
│           ├── types.ts             # Invoice, Payment, Receipt, Deployment, Challenge
│           ├── bin/
│           │   └── passport-fetch.ts
│           └── __tests__/           # vitest
│
├── apps/
│   └── web/                         # Next.js App Router: dashboard + seller API + receipt
│       ├── package.json
│       ├── next.config.ts
│       ├── tsconfig.json
│       ├── app/
│       │   ├── layout.tsx
│       │   ├── globals.css          # neo-brutalist "cross-border receipt" theme
│       │   ├── page.tsx             # landing: hero, how it works, proof, rules, FAQ
│       │   ├── not-found.tsx
│       │   ├── dashboard/page.tsx   # health + one-button run + pipeline + recent calls
│       │   ├── receipt/[invoiceId]/page.tsx
│       │   └── api/
│       │       ├── premium/asset-report/route.ts   # paid demo API (withPassport)
│       │       ├── passport/receipt/[invoiceId]/route.ts
│       │       ├── dashboard/state/route.ts
│       │       ├── demo/run/route.ts               # cooldown, daily cap, one run at a time
│       │       └── health/route.ts
│       ├── components/
│       │   ├── SiteHeader.tsx       # header, nav, footer
│       │   └── DashboardClient.tsx  # live health cards, run button, pipeline, recent calls
│       ├── lib/
│       │   ├── env.ts               # server env helpers
│       │   ├── deployment.ts        # bundles deployments/testnet.json at build time
│       │   ├── db.ts                # opens data/passport.db via sdk db helper
│       │   ├── demo-controls.ts     # hosted demo gate, cooldown, daily cap, origin check
│       │   ├── chain.ts             # health reads for dashboard, health route, demo pre-check
│       │   ├── receipt.ts           # receipt JSON builder
│       │   ├── horizon.ts           # live asset report from Horizon testnet
│       │   ├── demo-agent.ts        # server demo agent (uses passportFetch + DEMO_AGENT_PRIVATE_KEY)
│       │   ├── links.ts             # Arbiscan / LZ Scan / Stellar Expert URL builders
│       │   └── format.ts
│       ├── __tests__/
│       │   └── demo-controls.test.ts
│       └── public/
│
├── scripts/
│   ├── resolve-lz.ts                # LayerZero registry -> EIDs + EndpointV2 -> deployments
│   ├── build-options.ts             # type-3 options hex for Stellar lzReceive -> deployments
│   ├── deploy-evm.ts                # deploy PassportRouter
│   ├── deploy-stellar.ts            # deploy PassportSettlement
│   ├── set-peers.ts                 # EVM setPeer + Stellar set_peer
│   ├── fund.ts                      # router ETH float, vault USDC, seller trustline, agent USDC+ETH
│   ├── gate-pay.ts                  # day-2 gate: real 0.25 USDC pay() -> USDC at seller on Stellar
│   ├── doctor.ts                    # R14 checks (+ --remote <url>)
│   ├── e2e.ts                       # full testnet flows + latency/fee logging + evidence
│   ├── retry-lz.ts                  # re-drive a failed message
│   └── demo.ts                      # local one-command demo (start web, print URL)
│
├── deployments/
│   └── testnet.json                 # public addresses + resolved LayerZero data; no secrets
│
├── docs/
│   ├── evidence.md                  # dated flows + explorer links (never invented)
│   ├── spikes.md                    # S1–S7 results, commands, versions, go/no-go
│   ├── cost-latency.md              # measured table
│   └── security.md                  # trust model, owner powers, threat notes
│
└── data/                            # gitignored
    └── passport.db                  # SQLite (invoices, demo_runs, kv)
```

---

## 2. Ownership by folder

| Folder | Owns | Must not contain |
|---|---|---|
| `contracts-evm` | USDC intake, invoice single-use, LayerZero send, ETH float | Seller logic, HTTP code, secrets |
| `contracts-stellar` | Peer-verified receive, invoice single-use, cap, vault, USDC transfer to seller | HTTP code, UI text, off-chain URLs |
| `packages/sdk` | Codec, x402 headers, seller middleware, client, chain reads/writes, DB schema | Demo-only policy (rate limits), UI |
| `apps/web` | Landing, dashboard, seller API route, receipts, demo agent, rate limits | Contract rules that must be enforced on-chain |
| `scripts` | Registry resolution, deploy, peers, fund, doctor, e2e, retry | App logic that belongs in SDK |
| `deployments` | Public addresses, resolvedAt, demo settings | Any key or secret |
| `docs` | Evidence, spikes, cost/latency, security | Claims that are not proven |

---

## 3. Dependency direction

```
contracts-evm (standalone Foundry)
contracts-stellar (standalone Cargo)
packages/sdk  ──> deployments/testnet.json, codec.golden.json
apps/web      ──> packages/sdk, SQLite (server only), Horizon, Stellar RPC, Arbitrum RPC
scripts       ──> packages/sdk, deployments, forge/cast, stellar CLI, docs/evidence.md
```

- No circular imports. Shared chain/format logic lives in `packages/sdk`.
- Server-only SDK modules (`db.ts`, `seller.ts`, `evm.ts` with keys) must not be imported into client components.
- The demo agent logic (`apps/web/lib/demo-agent.ts`) uses `passportFetch` from the SDK; it does not re-implement the payment flow.

---

## 4. Naming and conventions

- TypeScript: files `kebab-case.ts`; React components `PascalCase.tsx`; functions/variables `camelCase`; types `PascalCase`.
- Solidity: `PascalCase` contracts, `camelCase` functions, `SCREAMING_SNAKE_CASE` constants; custom errors.
- Rust: `snake_case` functions, `PascalCase` types.
- SQL tables: plural `snake_case` (`invoices`, `demo_runs`, `kv`).
- Amounts: `bigint` raw units in TS, `uint64`/`uint256` (6 dp) in Solidity, `i128` (7 dp) in Rust. Store as decimal strings in SQLite.
- Prices at API edges: decimal strings (`"0.25"`). Challenges use raw strings (`"250000"`).
- Time: unix seconds for invoice timestamps; milliseconds for latency logs. Name them clearly (`created_at` s, `latency_ms` ms).
- Status strings: `challenged`, `proof_received`, `paid`, `served`, `failed`. Not interchangeable with other words.
- Keep the repo free of `console.log` of secrets, signed txs or full error objects from viem that may include keys.

---

## 5. Root scripts (target `package.json`)

| Script | Runs |
|---|---|
| `build:evm` | `cd contracts-evm && forge build` |
| `build:stellar` | `cd contracts-stellar && cargo build --target wasm32v1-none --release -p passport-settlement` (Stellar CLI 25.1.0 rejects Rust 1.91.0) |
| `resolve-lz` | `tsx scripts/resolve-lz.ts` |
| `build:options` | `tsx scripts/build-options.ts` |
| `deploy:evm` | `tsx scripts/deploy-evm.ts` |
| `deploy:stellar` | `tsx scripts/deploy-stellar.ts` |
| `set-peers` | `tsx scripts/set-peers.ts` |
| `fund` | `tsx scripts/fund.ts` |
| `gate:pay` | `tsx scripts/gate-pay.ts` |
| `passport-fetch` | `tsx packages/sdk/src/bin/passport-fetch.ts` |
| `doctor` | `tsx scripts/doctor.ts` |
| `e2e` | `tsx scripts/e2e.ts` |
| `retry-lz` | `tsx scripts/retry-lz.ts` |
| `demo` | `tsx scripts/demo.ts` (starts web) |
| `dev` | `npm run dev -w web` |
| `build` | `npm run build -w web` (Next.js build; bundles SDK source via `transpilePackages`) |
| `typecheck` | tsc for sdk + web |
| `test` | vitest + forge test + cargo test |

Workspaces: `packages/*`, `apps/*`. Node engines: `>=22.12`.

---

## 6. Build order (matches AGENTS.md)

1. `docs/spikes.md` plan; day-1 gate spikes S1/S2/S5; `deployments/testnet.json` from `resolve-lz`.
2. EVM router + tests; Stellar settlement + tests; golden vector in all three languages.
3. `set-peers` + `fund`; scripted end-to-end gate (day 2).
4. SDK: codec, challenge, seller, client, chain reads.
5. Web: demo seller API, receipts, dashboard, one-button run; hosted deploy.
6. `doctor`, `e2e`, `retry-lz`; tests + CI; verified contracts.
7. Rehearsals, README, security note, cost/latency table, 90-second video.
8. Buffer; submit.

Each step ends with a green check before the next starts.

---

## 7. What must not be created

- No `frontend/` + `backend/` split. One Next.js app does UI + seller API.
- No second EVM chain or second rail in the MVP.
- No Postgres, Redis, Docker, queues, cloud functions, or serverless-hosted SQLite.
- No separate "facilitator" service. The seller middleware and the Stellar view are enough.
- No extra contracts folder for stretch work until the MVP passes.
- No test frameworks other than `forge test`, `cargo test`, `vitest`.
