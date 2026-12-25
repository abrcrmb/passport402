# Passport 402 — Architecture

**Status:** Draft v1.0 — December 21, 2026
**Read first:** `ARCHITECTURE_ESSENTIALS.md` (short outline). This file has the full detail.
**Related:** `PRD.md`, `project_structure.md`, `AGENTS.md`, `CLAUDE.md`.

---

## 1. Overview and principles

Passport 402 moves the payment step of one x402 API call from an EVM chain (Arbitrum Sepolia) to Stellar.

1. **Arbitrum Sepolia (EVM).** `PassportRouter.sol` takes the agent's USDC, marks the invoice used, and sends one LayerZero message. It pays the LayerZero fee from its own ETH float.
2. **LayerZero V2.** Verifies and delivers the message from Arbitrum Sepolia to a Soroban contract on Stellar testnet.
3. **Stellar testnet.** `PassportSettlement` (a LayerZero OApp) accepts only messages from the router peer. It pays the seller in Stellar USDC from its vault and records the invoice.
4. **Off-chain (one Next.js app).** The seller middleware issues the 402 challenge and checks `is_paid` on Stellar before it serves. A demo paid API, a dashboard with a one-button run, and a receipt page sit beside it. `passport-fetch` is the agent client.

### Design principles

- **The Stellar contract decides what is paid.** The seller never trusts a header, a screenshot or an operator signature. It reads `is_paid(invoiceId)` from chain.
- **The message is built by the router, not by the agent.** The agent gives only `(invoiceId, stellarSeller, amount6)`. The router encodes the message. LayerZero peer checks block forged messages.
- **Fail closed.** If a check fails, the transaction reverts. No partial transfer. A failed `lzReceive` leaves the message undelivered and retryable.
- **Small MVP first.** One rail (LayerZero), one EVM chain (Arbitrum Sepolia), one settlement contract, one seller wrapper. Stretch comes after the gate and the MVP.
- **Hosted demo first-class.** Judges click one button and see three explorers. The local demo is one command.
- **Honest trust model.** Operator funds the Stellar vault and the ETH float, and collects Arbitrum Sepolia USDC. This is written down in `docs/security.md` and the README.

---

## 2. Tech stack

| Layer | Choice | Version / notes |
|---|---|---|
| EVM contracts | Solidity + Foundry | Solidity `0.8.24+`; `forge test`, `cast` |
| EVM libraries | OpenZeppelin Contracts (`Ownable`, `SafeERC20`, `ReentrancyGuard`, `Pausable`) | 5.x |
| LayerZero on EVM | `EndpointV2` interface (`ILayerZeroEndpointV2`) | Minimal local interface; resolve endpoint + EID from registry |
| Stellar contract | Rust + LayerZero Stellar OApp crates (`#[lz_contract]`, `#[oapp]`, `LzReceiveInternal`) | One crate. SDK version pinned by LayerZero crates (docs example: `soroban-sdk` 25.1.1). Record exact version. |
| Contract tooling | Stellar CLI | `30.0.1`; target `wasm32v1-none` |
| Stellar client | `@stellar/stellar-sdk` | `17.4.0` |
| EVM client / scripts | `viem` | 2.x |
| Runtime | Node.js | `22.12+` |
| App | Next.js (App Router) + React + TypeScript | One app: dashboard + seller API + receipt + demo |
| Styles | Tailwind CSS | Utility classes only |
| Index / state | SQLite via `better-sqlite3` | Single file `data/passport.db`; WAL mode |
| Validation | `zod` | Env, API input, payload checks |
| Tests | `forge test`, `cargo test`, `vitest` | CI on GitHub Actions |
| x402 | x402 v2 HTTP shape (headers + base64 JSON), custom scheme `passport` | Confirm field names in spike S4 |
| Stellar USDC | Testnet USDC SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (7 dp) | Default x402 testnet asset |
| Arbitrum Sepolia USDC | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (6 dp) | Circle test USDC on Arbitrum Sepolia |

Pinned versions are non-negotiable. Do not upgrade dependencies.

---

## 3. System diagram

```
                                   +----------------------------------------------+
                                   |            Next.js app (one Node host)       |
  Judge (browser, no wallet) ----->|  /dashboard      one-button demo             |
                                   |  /receipt/[id]   status page                 |
                                   |  /api/premium/asset-report  (seller API)     |
  Agent / passport-fetch --------->|  withPassport(handler) -> 402 / 202 / 200    |
                                   |  /api/passport/receipt/[invoiceId]           |
                                   +---------+----------------------+-------------+
                                             | is_paid() view       | SQLite (invoices)
                                             v                      v
                                   +-------------------+     +-------------------+
                                   | Stellar RPC       |     | data/passport.db  |
                                   +---------+---------+     +-------------------+
                                             ^
                                             | read
+-----------------------+          +---------+------------------+
| PassportSettlement    |          |  Stellar testnet        |
| (Soroban OApp)        |          |  USDC (SEP-41, 7 dp)    |
| - peer check (LZ)     |--------->|  transfer to seller     |
| - invoice single-use  |          |  refundable vault       |
| - cap + vault check   |          +-------------------------+
| - payment_settled     |
+----------+------------+
           ^  lzReceive (executor)
           |  peer-verified message
+----------+-----------------------+
| LayerZero V2 (DVN -> executor)   |  <-- LayerZero Scan (GUID)
+----------+-----------------------+
           ^  endpoint.send (native fee from ETH float)
+----------+-----------------------+
| PassportRouter.sol (Arbitrum Sepolia)|  <-- Arbiscan
| - pay(invoiceId, seller, amount6)|
| - pulls USDC, marks invoice used |
| - holds ETH float, sends message |
+----------+-----------------------+
           ^  approve + pay (USDC + ETH from agent)
+----------+-----------------------+
| Agent on Arbitrum (passport-fetch)   |
+----------------------------------+
```

**Key point:** each side has one job. Arbitrum takes money and sends one message. Stellar checks the message and pays the seller. The seller reads Stellar state.

---

## 4. On-chain design — Stellar (`PassportSettlement`)

### 4.1 Role and crate

- One Soroban crate: `contracts-stellar/passport-settlement`.
- It is a LayerZero OApp: `#[lz_contract]`, `#[oapp]`, and `impl LzReceiveInternal`.
- The OApp default handles: executor auth, source peer check (`origin.sender == peer` for `origin.src_eid`), `endpoint.clear()` payload-hash check, then calls our `__lz_receive`.
- Dependency versions: LayerZero Stellar crates `@layerzerolabs/*-stellar-contracts` 4.0.28 (vendored into `contracts-stellar/dependencies/` with `npx build-utils-rust resolve --cwd . --cargo-dir .`; gitignored), `soroban-sdk` 25.1.1, `soroban-sdk-macros` 25.1.1 (pinned in `contracts-stellar/Cargo.lock`), `stellar-strkey` 0.0.16 (pinned by `soroban-sdk`). Do not mix Soroban SDK majors in one crate.
- Build: `cargo build --target wasm32v1-none --release -p passport-settlement` (produces `passport_settlement.wasm`). Stellar CLI 25.1.0 refuses to run `stellar contract build` with Rust 1.91.0, so `npm run build:stellar` calls cargo directly.
- Test note: `Cargo.lock` pins `ed25519-dalek` 2.2.0. Version 3.0.0 breaks the `soroban-env-host` 25.0.1 testutils build with `rand` 0.8.

### 4.2 Storage

```rust
enum DataKey {
    Config,
    Paused,
    Payment(BytesN<32>),   // invoice_id -> Payment
    Count,                  // total settlements (optional, cheap stat)
}

struct Config {
    owner: Address,
    usdc: Address,                 // testnet USDC SAC
    evm_eid: u32,                  // Arbitrum Sepolia LayerZero EID (from registry)
    evm_router: BytesN<32>,        // router address as 32-byte peer (left-padded EVM address)
    max_invoice_amount7: i128,     // default 1 USDC = 10_000_000
    min_invoice_amount7: i128,     // 1 (raw unit)
}

struct Payment {
    invoice_id: BytesN<32>,
    seller: Address,
    amount7: i128,
    payer: BytesN<20>,
    settled_at: u64,
}
```

- The OApp macros store peer data in the OApp's own persistent storage; do not duplicate it. `Config.evm_eid` and `Config.evm_router` record the path from the constructor; `get_config()` reports the live owner and the live OApp peer for `evm_eid` when set.
- Use `env.ledger().timestamp()` (seconds) for `settled_at`.
- Persistent entries: the `#[storage]` accessors extend `Payment` TTL on read and write. `__lz_receive` also extends instance TTL explicitly because the OApp receiver entry point does not use `#[contract_impl]`.

### 4.3 Public functions

Owner (operator) only:

```rust
fund(amount7: i128)                         // transfer USDC from owner to the contract vault
withdraw(amount7: i128, to: Address)        // owner only; to any address (treasury move)
set_paused(paused: bool)
set_max_invoice_amount(amount7: i128)       // bounds: 1 .. 10 * 10^7
```

Open views:

```rust
is_paid(invoice_id: BytesN<32>) -> bool
get_payment(invoice_id: BytesN<32>) -> Option<Payment>
vault_balance() -> i128                     // USDC.balance(&contract)
get_config() -> Config
```

Constructor:

```rust
__constructor(owner, endpoint, usdc, evm_eid, evm_router, max_invoice_amount7)
// owner is also the LayerZero delegate. Rejects evm_eid == 0 or max outside 1 .. 10 * 10^7 (InvalidConfig).
// Stores Config with min_invoice_amount7 = 1. The OApp peer is set later by set_peer.
```

OApp entry points (generated by macros): `lz_receive`, `quote`, `set_peer`, and config functions. The only inbound custom logic is `__lz_receive`.

### 4.4 `__lz_receive` algorithm

```
1. Decode `message` with the fixed layout (ARCHITECTURE §5). Any length or field error -> panic (revert).
2. require not Paused, else revert Paused.
3. require payment(invoice_id) is None, else revert AlreadyPaid.
4. amount7 = amount6 * 10 (checked). require amount7 >= min and amount7 <= max, else InvalidAmount.
5. require seller is a valid StrKey G... or C... Address, else InvalidSeller.
6. require usdc.balance(this) >= amount7, else InsufficientVault.
7. usdc.transfer(this -> seller, amount7).
8. store Payment { invoice_id, seller, amount7, payer, settled_at: now }; Count += 1.
9. emit payment_settled { invoice_id, seller, amount7, payer, settled_at }.
```

- The OApp peer check runs before step 1. A message from any other sender or EID never reaches this code.
- Any panic reverts `endpoint.clear()` as well, so LayerZero keeps the message undelivered and it can be retried after the cause is fixed (for example `fund`). Test this behavior in the spike and in a unit test if possible.
- One invoice pays once. One message carries one invoice in the MVP.
- Decoder errors: bad version -> `InvalidVersion`; length is not `62 + seller_len` -> `InvalidLength`; `seller_len` outside `1..=64` -> `InvalidSellerLength`; seller is not a valid `G...` or `C...` StrKey -> `InvalidSeller` (checked with `stellar-strkey`). Only G and C StrKeys are accepted.
- `Count` increments with a checked add. `Payment` persistent entries auto-extend TTL on read and write; `__lz_receive` also extends instance TTL explicitly.

### 4.5 Events

| Event | Fields |
|---|---|
| `payment_settled` | `invoice_id`, `seller`, `amount7`, `payer`, `settled_at` |

### 4.6 Errors

`Paused`, `AlreadyPaid`, `InvalidAmount`, `InvalidSeller`, `InsufficientVault`, `MathOverflow`, `NotOwner`, `InvalidConfig`, `InvalidVersion`, `InvalidLength`, `InvalidSellerLength`.

The OApp layer can also revert with `OAppError::NoPeer` (#2001) for an unset source EID or `OAppError::OnlyPeer` (#2002) for a wrong sender.

### 4.7 Notes and invariants

| # | Invariant | Enforced by |
|---|---|---|
| SI1 | Only the router peer can trigger a payment. | LayerZero OApp peer + EID check |
| SI2 | One invoice pays once. | `Payment(invoice_id)` presence + revert |
| SI3 | A payment never exceeds the per-invoice cap. | `max_invoice_amount7` |
| SI4 | A payment never moves more than the vault holds. | `usdc.balance(this) >= amount7` |
| SI5 | The seller receives exactly `amount6 * 10` (7 dp). | Conversion + transfer |
| SI6 | Only the owner can move vault funds out. | `owner.require_auth()` |
| SI7 | A failed delivery moves no funds and no state. | Soroban atomic revert |

---

## 5. Message format (codec)

Shared by Solidity (encode) and Rust (decode). Big-endian, packed.

| Offset | Size | Field | Rule |
|---|---|---|---|
| 0 | 1 | `version` | must be `1` |
| 1 | 32 | `invoice_id` | any 32 bytes |
| 33 | 1 | `seller_len` | `1..=64` |
| 34 | `seller_len` | `seller` | UTF-8, `G…` or `C…` StrKey; decode with `Address::from_string` (verify the exact SDK call in spike S1) |
| 34 + seller_len | 8 | `amount6` | `u64` big-endian; USDC 6 decimals |
| 42 + seller_len | 20 | `payer` | EVM address bytes |

- Total length = `62 + seller_len`. Reject everything else.
- `amount7 = amount6 * 10` (checked `i128`).
- `payer` is stored as `BytesN<20>` for the event and the receipt.
- **Golden vector:** `packages/sdk/src/codec.golden.json` holds one hex message with known fields. Foundry and Rust both test against it. Any codec change updates the vector and both tests.

---

## 6. On-chain design — Arbitrum Sepolia (`PassportRouter`)

### 6.1 Role

`contracts-evm/src/PassportRouter.sol`. It is a payment desk and a LayerZero sender. It does not verify Stellar settlement.

### 6.2 Config storage

```solidity
address public owner;                    // operator (minimal owner check, NotOwner)
address public immutable usdc;           // Arbitrum Sepolia USDC
address public immutable endpoint;       // LayerZero EndpointV2 (from registry)
uint32  public stellarEid;               // 40600 (from registry)
bytes32 public stellarPeer;              // Stellar settlement address as 32-byte peer
bytes   public options;                  // type-3 options for Stellar lzReceive (owner sets; built by script)
mapping(bytes32 => bool) public used;    // invoiceId -> paid
bool public paused;
```

Constants: `USDC_DECIMALS = 6`, `MAX_SELLER_LEN = 64`, `MESSAGE_VERSION = 1`.

Constructor: `constructor(address initialOwner, address endpoint, address usdc, uint32 stellarEid, bytes32 stellarPeer, bytes options)`. It rejects zero `initialOwner`/`endpoint`/`usdc` (`ZeroAddress`), zero EID (`BadEid`) and empty options (`BadOptions`). `stellarPeer` may be zero at deploy; `pay` reverts `PeerNotSet` until the owner sets it. Emits `PeerSet`. `receive()` accepts ETH and emits `GasFunded`.

### 6.3 Public functions

```solidity
pay(bytes32 invoiceId, string calldata stellarSeller, uint64 amount6) external;
quotePay(bytes32 invoiceId, string calldata stellarSeller, uint64 amount6) external view returns (uint256 nativeFee);
```

`pay` steps:
1. Require not paused.
2. Require `invoiceId != 0`, `!used[invoiceId]`, `amount6 > 0`, `sellerLen in 1..64`.
3. `used[invoiceId] = true`.
4. `USDC.safeTransferFrom(msg.sender, address(this), amount6)` (agent must approve the router once).
5. Encode the message (§5) with `payer = msg.sender`.
6. `MessagingParams memory p = MessagingParams({ dstEid: stellarEid, receiver: stellarPeer, message: msg, options: options, payInLzToken: false })`. `pay` also reverts `PeerNotSet` if `stellarPeer` is zero.
7. `MessagingFee memory fee = EndpointV2(endpoint).quote(p, address(this));`
8. Require `address(this).balance >= fee.nativeFee`, else revert `LowGasFloat`.
9. `EndpointV2(endpoint).send{value: fee.nativeFee}(p, payable(address(this)));`
10. Emit `InvoicePaid(invoiceId, msg.sender, stellarSeller, amount6, guid)`.

- The refund from LayerZero goes back to the router (ETH float).
- A failed `pay` reverts every state change (including `used`).
- Reentrancy: `nonReentrant` on `pay`; USDC is a trusted token.
- `pay` is permissionless. Anyone can pay for any seller with their own USDC. That is intended.

Owner functions:

```solidity
setPeer(uint32 eid, bytes32 peer)        // set Stellar EID + peer in one call (emits PeerSet); peer must be non-zero
setOptions(bytes calldata options)       // options hex from scripts/build-options; must be non-empty
pause() / unpause()                      // emit RouterPaused() / RouterUnpaused()
fundGas() external payable               // top up the ETH float (rejects 0); receive() also accepts ETH
withdrawGas(address to, uint256 amount)  // owner only; emits GasWithdrawn
withdrawUSDC(address to, uint256 amount) // owner only: sweep collected USDC (rebalance); emits UsdcWithdrawn
```

Views: `used(invoiceId)`, `quotePay(...)`, `ethFloat()` (`address(this).balance`), `usdcCollected()`.

### 6.4 Events

| Event | Fields |
|---|---|
| `InvoicePaid` | `invoiceId` (indexed), `payer` (indexed), `stellarSeller`, `amount6`, `guid` |
| `PeerSet` | `eid`, `peer` |
| `OptionsSet` | `options` |
| `GasFunded` | `from`, `amount` |
| `GasWithdrawn` | `to`, `amount` |
| `UsdcWithdrawn` | `to`, `amount` |
| `RouterPaused` / `RouterUnpaused` | — |

Note: Solidity puts errors and events in one namespace. The pause events are named `RouterPaused` / `RouterUnpaused` because the error `Paused` already uses that name.

### 6.5 Errors

`ZeroInvoice`, `InvoiceUsed`, `BadAmount`, `BadSeller`, `Paused`, `LowGasFloat`, `TransferFailed`, `NotOwner`, `PeerNotSet`, `BadEid`, `BadOptions`, `ZeroAddress`.

### 6.6 Notes and invariants

| # | Invariant | Enforced by |
|---|---|---|
| EI1 | One invoice sends at most one message. | `used[invoiceId]` set before send; revert rolls back |
| EI2 | The router sends only to the configured Stellar EID and options. | Fixed config; owner-only setters |
| EI3 | The agent cannot choose the recipient contract or the message format. | `pay` takes only invoice, seller, amount |
| EI4 | The router holds no funds except the gas float and collected USDC. | No other withdraw path |
| EI5 | Fee comes from the float, so agents need no ETH for LayerZero (they still need ETH for Arbitrum gas). | `quote` + `send{value: fee}` |

### 6.7 LayerZero EVM integration details (verified in spike S2)

- Resolve from the LayerZero deployments registry: Arbitrum Sepolia EID, `EndpointV2` address. Do not hardcode from memory. Save `resolvedAt` in `deployments/testnet.json`.
- `ILayerZeroEndpointV2` minimal interface: `quote(MessagingParams, address) returns (MessagingFee)`, `send(MessagingParams, address payable) returns (MessagingReceipt)`, and structs `MessagingParams { uint32 dstEid; bytes32 receiver; bytes message; bytes options; bool payInLzToken; }`. `receiver` is the Stellar settlement peer bytes32 (the default receiver). Spike S2 delivered a message with this layout; the OApp peer check runs on Stellar.
- Options: build a type-3 option with an `lzReceive` gas setting for Stellar in `scripts/build-options.ts` (use LayerZero's options builder package or the documented encoding), store the hex in deployments, and set it on the router. Spike S2 must prove a delivered message with these options.
- Destination peer bytes32: take the Stellar contract ID payload (the 32 bytes inside the `C…` StrKey), not the text address. EVM side stores that as `stellarPeer`. Stellar side calls `set_peer(arbitrumSepoliaEid, evmRouterAsBytes32)` where `evmRouterAsBytes32` is the 20-byte address left-padded to 32 bytes.
- Delivery: LayerZero's executor calls the Stellar OApp `lz_receive` after DVN verification. Delivery time on testnet is measured in spike S6.

---

## 7. Off-chain design

### 7.1 One Next.js app (`apps/web`)

Routes:

| Route | Type | Purpose |
|---|---|---|
| `/` | page | Landing: what, who, 3-step diagram, links (GitHub, hosted demo, video). |
| `/dashboard` | page | Health cards, "Run paid request" button, live invoice pipeline, recent receipts. |
| `/receipt/[invoiceId]` | page | Public receipt: status, amount, seller, three explorer links, payload if served. |
| `/api/premium/asset-report` | route | Demo paid API behind `withPassport`. Price 0.25 USDC. Query: `?asset=CODE:ISSUER` (default a fixed demo asset). Returns JSON from Horizon testnet data. |
| `/api/passport/receipt/[invoiceId]` | route | JSON receipt for the client and the receipt page. |
| `/api/dashboard/state` | route | Health + last invoices for the dashboard (polled every 3 s). |
| `/api/demo/run` | route (POST) | Runs one full paid call with the server demo agent. Rate limited (1 per 20 s, daily cap). Returns `{invoiceId}` and the final result. |
| `/api/health` | route | Short `doctor` result (JSON). |

- Server-side code reads SQLite and Stellar RPC. No wallet connection is needed in the browser.
- The demo agent key (`DEMO_AGENT_PRIVATE_KEY`) lives only in host env. Testnet only. Never exposed to the browser.
- `NEXT_PUBLIC_*` is not used for addresses. The deployment file is imported at build time.

### 7.2 Seller middleware (`packages/sdk/src/seller.ts`)

```ts
withPassport(handler, {
  price: "0.25",             // USDC, decimal string
  stellarAddress: "G...",    // seller's Stellar account (or C...)
  resource?: string,         // optional stable resource key; default: pathname
})
```

Request handling:

```
1. If header PAYMENT-SIGNATURE is absent:
     create invoice: id = randomBytes(32); save {id, resource, price6, price7, seller, created_at, status: "challenged"}
     respond 402 with header PAYMENT-REQUIRED: base64(JSON challenge v2, scheme "passport")
     body: { error, invoiceId, payWith: "passport-fetch", receipt: "/api/passport/receipt/<id>" }
2. If header PAYMENT-SIGNATURE is present:
     decode base64 JSON; validate shape with zod; extract invoiceId, txHash (optional)
     look up invoice; unknown -> 402 with a NEW invoice (do not trust unknown IDs)
     resource mismatch -> 403
     status in DB == "served" and within 15 min -> 200 cached payload (idempotent retry)
     read Stellar view is_paid(invoiceId) (through a tiny cache of 1 s per invoice)
     if not paid -> 202, headers: Location: /api/passport/receipt/<id>, Retry-After: 2
     if paid -> get_payment(invoiceId); require payment.seller == invoice.seller and payment.amount7 == invoice.price7; else 403
     call handler -> 200 with JSON; save status "served", tx hashes, served_at; cache payload for the 15 min retry window
```

- The proof is only a hint. The `is_paid` view decides.
- The `402` challenge uses the real x402 v2 HTTP shape (confirm in spike S4):

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": { "url": "https://host/api/premium/asset-report", "description": "Stellar asset report", "mimeType": "application/json" },
  "accepts": [{
    "scheme": "passport",
    "network": "eip155:421614",
    "amount": "250000",
    "asset": "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    "payTo": "0x<PassportRouter>",
    "maxTimeoutSeconds": 300,
    "extra": {
      "invoiceId": "0x<32 bytes hex>",
      "stellarSeller": "G...",
      "stellarSettlement": "C...",
      "stellarAsset": "CBIELTK...",
      "stellarAmount": "2500000",
      "name": "USDC",
      "version": "2"
    }
  }]
}
```

- Header names per x402 v2: `PAYMENT-REQUIRED` (server → client, base64 JSON) and `PAYMENT-SIGNATURE` (client → server, base64 JSON). `passport-fetch` uses them. Confirm the exact `PaymentPayload` field names in spike S4; our `payload` carries `{invoiceId, txHash}`.

### 7.3 Client (`passport-fetch`, `packages/sdk/src/client.ts` + bin)

```
passport-fetch <url> [--key <0x...> | env AGENT_PRIVATE_KEY] [--json] [--timeout 120]
```

Steps:
1. `GET url`. If `200`, print body (free).
2. If `402`: decode `PAYMENT-REQUIRED`; pick the `passport` option; check network is Arbitrum Sepolia and asset is USDC.
3. Ensure USDC allowance for the router (approve max once). Call `router.pay(invoiceId, stellarSeller, amount)`. Print Arbiscan link.
4. `GET url` with `PAYMENT-SIGNATURE` (base64 JSON `{x402Version: 2, scheme: "passport", network: "eip155:421614", payload: {invoiceId, txHash}}`).
5. While `202`: wait `Retry-After` (2 s), repeat step 4. Up to `timeout` (120 s).
6. On `200`: print body (pretty JSON or `--json` for machines) and the links: Arbiscan tx, LayerZero Scan (by tx hash), Stellar Expert tx (from the receipt).
7. On timeout: exit 1; print the receipt URL.

### 7.4 Receipt (`/api/passport/receipt/<invoiceId>`)

```json
{
  "invoiceId": "0x...", "status": "served",
  "amount6": "250000", "amount7": "2500000",
  "seller": "G...", "resource": "/api/premium/asset-report",
  "baseTx": "0x...", "lzGuid": "0x...", "stellarTx": "...",
  "links": { "base": "...", "lzScan": "...", "stellar": "..." }
}
```

- `status`: `challenged` (402 sent) → `proof_received` (202 sent) → `paid` (Stellar `is_pending` false → see note) → `served`. The DB stores `challenged | proof_received | paid | served`; `paid` is set when `is_paid` turns true (before handler returns).
- All fields are public. No auth.

### 7.5 Dashboard and demo agent

- **Health cards:** router ETH float, vault USDC, demo agent USDC + ETH, peers configured (yes/no), last 10 delivery latencies, last error.
- **Pipeline row per invoice:** `challenged → paid on Arbitrum → message delivered → settled on Stellar → served`. Show the timestamp per step when known. Steps map to: invoice row, Arbitrum tx hash, LayerZero Scan status / Stellar `is_paid`, Stellar tx hash, `served`.
- **Run paid request button:** `POST /api/demo/run` → server demo agent runs `passportFetch` against `http://localhost:<port>/api/premium/asset-report`, returns; the page polls `/api/dashboard/state` and advances the row live. One run at a time (lock), 20 s cooldown, daily cap `DEMO_DAILY_RUNS` (default 100).
- **Demo agent wallet:** `DEMO_AGENT_PRIVATE_KEY` (Arbitrum Sepolia). Funded by `scripts/fund.ts` (faucet instructions + transfer from operator). The demo agent holds only test funds.

### 7.6 Demo paid API (asset report)

`GET /api/premium/asset-report?asset=USDC:GBBD47...`

- Builds the report from live Horizon testnet data: whether the asset exists, issuer account flags (`auth_required`, `auth_revocable`, `auth_clawback_enabled`), a sample of trustlines, last payment time; plus the fetched-at timestamp and the data source. If Horizon lacks data, the report says "no data", never fake numbers.
- This is a higher-ticket ($0.25) product-shaped call, not "hello world". It also gives the demo a visible JSON payload.

### 7.7 SDK surface (`packages/sdk`)

```ts
// codec.ts      encodeMessage({invoiceId, seller, amount6, payer}) -> Uint8Array; decodeMessage(bytes)
// challenge.ts  encodePaymentRequired(obj) / decodePaymentRequired(header); encodeProof / decodeProof
// seller.ts     withPassport(handler, opts)
// client.ts     passportFetch(url, opts) -> { status, body, invoiceId, baseTx, stellarTx, lzGuid, links }
// evm.ts        payForInvoice({key, router, usdc, ...}) via viem; readEthFloat; readInvoiceUsed
// stellar.ts    isPaid(invoiceId), getPayment(invoiceId), vaultBalance(), readConfig()
// db.ts         SQLite schema + helpers (server only)
// types.ts      Invoice, Payment, Receipt, Deployment, Challenge
```

Rules: amounts are `bigint` in raw units; prices as decimal strings at the edge; no secrets in the SDK; signing in the caller; server-only modules marked and never imported into client components.

---

## 8. Data models

### 8.1 SQLite (schema v1, `apps/web` + scripts)

```sql
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,              -- 0x + 64 hex
  resource TEXT NOT NULL,
  seller TEXT NOT NULL,             -- Stellar StrKey (from deployment/demo seller)
  price6 TEXT NOT NULL,
  price7 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('challenged','proof_received','paid','served','failed')),
  created_at INTEGER NOT NULL,
  proof_at INTEGER,
  paid_at INTEGER,
  served_at INTEGER,
  base_tx TEXT,
  lz_guid TEXT,
  stellar_tx TEXT,
  served_payload TEXT               -- cached JSON for the 15-min idempotent retry
);
CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at DESC);

CREATE TABLE IF NOT EXISTS demo_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  invoice_id TEXT,
  status TEXT NOT NULL,             -- running | ok | failed
  error TEXT
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

- Store amounts as decimal strings.
- The DB is a cache plus the seller's invoice book. Deleting it does not lose paid funds; paid state lives on Stellar. Unserved invoices would be lost; that is acceptable on testnet (note in README).

### 8.2 `deployments/testnet.json`

```json
{
  "network": "testnet",
  "resolvedAt": "2026-12-21T00:00:00Z",
  "lzRegistry": "https://metadata.layerzero-api.com/v1/metadata/deployments",
  "arbitrumSepolia": {
    "chainId": 421614,
    "eid": 0,
    "endpointV2": "0x...",
    "usdc": "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    "router": "0x...",
    "optionsHex": "0x..."
  },
  "stellar": {
    "networkPassphrase": "Test SDF Network ; September 2015",
    "rpcUrl": "https://soroban-testnet.stellar.org",
    "eid": 40600,
    "endpointV2": "C...",
    "usdcSac": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    "settlement": "C...",
    "settlementPeerBytes32": "0x...",
    "seller": "G...",
    "evmRouterPeerBytes32": "0x000000000000000000000000<router 20 bytes>"
  },
  "demo": { "price6": "250000", "price7": "2500000", "vaultTarget7": "100000000" }
}
```

- No secrets. Secrets live only in `.env`.
- `scripts/resolve-lz.ts` fills `arbitrumSepolia.{eid,endpointV2}` and checks `stellar.eid`/`endpointV2` against the registry. Never trust a stale hardcoded value.

### 8.3 Environment variables (`.env.example`)

| Name | Used by | Secret? | Notes |
|---|---|---|---|
| `ARBITRUM_RPC_URL` | scripts, web (server), sdk | no | Arbitrum Sepolia RPC (default public) |
| `ARBITRUM_SEPOLIA_CHAIN_ID` | all | no | `421614` |
| `STELLAR_RPC_URL` | scripts, web (server), sdk | no | testnet RPC |
| `STELLAR_NETWORK` | all | no | `testnet` |
| `DEPLOYER_PRIVATE_KEY` | scripts | **yes** | EVM deployer/owner on Arbitrum Sepolia (testnet only) |
| `STELLAR_DEPLOY_SECRET` | scripts | **yes** | Stellar deployer/owner (testnet only) |
| `STELLAR_RETRY_SECRET` | web (server retry) | **yes** | dedicated Stellar retry executor with limited XLM (testnet only) |
| `DEMO_AGENT_PRIVATE_KEY` | web (demo run), scripts | **yes** | Arbitrum Sepolia agent key (testnet only) |
| `OPERATOR_STELLAR_SECRET` | scripts (`fund`, `withdraw`, `retry`) | **yes** | same as Stellar owner; testnet only |
| `DATA_DIR` | web, scripts | no | `./data` |
| `PORT` | web | no | `3000` |
| `PUBLIC_URL` | web, scripts | no | e.g. `http://localhost:3000` or hosted URL |
| `DEMO_DAILY_RUNS` | web | no | `100` |
| `HOSTED_DEMO` | web | no | `1` on host (enables the button) |
| `E2E_TIMEOUT_MS` | scripts | no | `180000` |

- `.env`, `data/`, `node_modules/`, Foundry `out/`, `cache/`, Rust `target/`, `.next/` are gitignored.
- Never print secrets, signed transactions or private keys in logs.

---

## 9. Flows

### 9.1 Setup (once per reset)

```
npm run resolve-lz        # read LayerZero registry; write EIDs + EndpointV2; validate Stellar EID
npm run build:options     # build type-3 options hex for Stellar lzReceive; write deployments
npm run deploy:evm        # deploy PassportRouter (owner=deployer, endpoint, usdc, eid, peer=0, options)
npm run deploy:stellar    # deploy PassportSettlement (owner, endpoint, usdc, evm EID, evm router peer, max)
npm run set-peers         # EVM router.setPeer(stellarEid, settlementPeer); Stellar set_peer(arbitrumEid, routerPeer)
npm run fund              # operator: ETH→router float; USDC→settlement vault; demo seller trustline; demo agent USDC+ETH
npm run doctor            # verify everything
```

- All scripts are idempotent where possible and print a short summary.
- Evidence lines (date, tx, link, purpose) append to `docs/evidence.md`.
- Any script that needs faucet funds fails with a clear message and the faucet URL. Faucets are manual first; a `fund` script tops up from the operator wallet.

### 9.2 Paid call (detail)

1. `GET /api/premium/asset-report` (no proof) → `402` + `PAYMENT-REQUIRED`; invoice row `challenged`.
2. Agent calls `router.pay(invoiceId, seller, amount6)`:
   - approve USDC once (client checks allowance)
   - router: mark used, pull USDC, quote fee, send message, emit `InvoicePaid`
   - Arbitrum tx confirmed (usually 2–5 s).
3. Agent sends `PAYMENT-SIGNATURE` → seller: invoice found, resource matches, `is_paid` false → `202` + `Location`; row `proof_received`, `base_tx` saved.
4. LayerZero: DVNs verify, executor calls `lz_receive` on Stellar. OApp verifies peer + endpoint, calls `__lz_receive`.
5. Settlement: decode, checks, USDC transfer to seller, store Payment, emit `payment_settled`. Stellar tx confirmed.
6. Seller's next poll: `is_paid` true, seller + amount match → call handler → `200`; row `served`, `stellar_tx`, `lz_guid`.
7. `passport-fetch` gets `200`, prints payload and links.

### 9.3 Failed delivery and retry

- `lzReceive` reverts (low vault, paused, bad config): the message stays undelivered; LayerZero Scan shows it as failed/stuck.
- Operator fixes the cause (for example `fund`), then runs `scripts/retry-lz.ts --invoice <id>`:
  - looks up the Arbitrum tx / GUID,
  - asks LayerZero Scan (or the executor) for status,
  - re-drives delivery via the documented LayerZero retry path for Stellar (verify exact mechanism in spike S6; if self-service retry is not available on Stellar testnet, escalate through LayerZero's retry tooling and document the exact steps),
  - confirms `is_paid`.
- The seller keeps returning `202` until `is_paid` is true. The agent's `passport-fetch` times out with the receipt URL.

### 9.4 Duplicate and wrong inputs

- Same `invoiceId` paid twice on Arbitrum → router reverts `InvoiceUsed`.
- Same invoice message delivered twice → settlement reverts `AlreadyPaid`.
- Unknown proof → seller creates a new invoice (402). Mismatched resource → 403.
- Paid but wrong seller/amount → seller 403 (can happen only if the agent paid a different invoice; no funds lost for the seller).

### 9.5 Testnet reset drill

1. Notice: `doctor` fails (contract not found / endpoint mismatch / USDC balance zero).
2. `resolve-lz` → `build:options` → `deploy:evm` → `deploy:stellar` → `set-peers` → `fund` → `doctor`.
3. `e2e` twice; append evidence. Update the hosted deployment's env/deployments file and redeploy.
4. Update README addresses and re-record the video if a link died.

---

## 10. Security and trust model

### 10.1 What is verified on-chain

- **Message origin.** LayerZero OApp peer check on Stellar: only the configured EVM router (peer bytes32) on the configured source EID can deliver. A forged message from any other address or chain is rejected by the OApp before our code runs.
- **Payment rules.** Invoice single-use, per-invoice cap, vault balance, seller address validity, exact amount conversion.
- **Seller payment proof.** `is_paid(invoiceId)` + `get_payment(invoiceId)` read from Stellar. The seller checks seller and amount against its own invoice row.

### 10.2 What is trusted (the operator)

- **Stellar vault liquidity.** The operator funds the USDC vault. If it is empty, payments fail (message reverts, retry later). The operator cannot mark an invoice paid by hand.
- **Arbitrum Sepolia USDC and ETH float custody.** Collected USDC and leftover ETH sit in the router. The owner can withdraw them. That is the float and the settlement balance.
- **Owner powers.** Pause, set options, set peer/EID, set max invoice, withdraw vault, withdraw router balances. On testnet the owner is a single testnet key. On mainnet this would need a multisig + timelock. Say so in the README.
- **Refunds.** If a payment can never be delivered, the operator can refund the payer from the router's USDC balance by hand. Not automated in the MVP.

### 10.3 Threat notes

| Threat | Answer |
|---|---|
| Fake "paid" proof to the seller | Proof is only a hint; seller reads `is_paid` from Stellar. |
| Replay the same proof | Idempotent for the same invoice + resource for 15 min; a new resource needs a new invoice. |
| Forged cross-chain message | OApp peer + EID check; endpoint payload hash check. |
| Double payment | `used` on Arbitrum; `AlreadyPaid` on Stellar. |
| Pay a different seller | The agent chooses the seller in `pay`; the message pays exactly that seller. No third party can change it. |
| Steal from the vault | Only owner withdraw; only `__lz_receive` can pay a seller from a verified message; invoice single-use. |
| Griefing: tiny payments | `min_invoice_amount7 = 1` raw unit and a cap; router requires `amount6 > 0`; per-invoice message cost limits spam (each message costs ETH from the float). |
| Agent drains ETH float | Fee paid from float; message size bounded (seller ≤ 64). Monitor float; pause if abused. |
| Secret leak | Keys only in `.env`; never logged; testnet only. |

---

## 11. Failure handling

| Failure | Where handled | Result |
|---|---|---|
| Router paused / invoice used / bad input | Router | Revert; no funds move |
| ETH float too low | Router | Revert `LowGasFloat`; `doctor` checks floor; `fundGas` |
| USDC transfer fails (approve missing) | Router | Revert; client approves |
| Wrong peer / wrong EID | Stellar OApp | Revert; message not delivered |
| Low vault / paused / bad payload | Stellar settlement | Revert; message retryable after fix |
| Delivery slow | Client | `202` + poll up to 120 s; receipt URL |
| Client times out | Client | Exit 1 with receipt URL; payment may still settle |
| Stellar RPC down at seller | Seller | Return `202` with `Retry-After`; do not serve unpaid |
| Seller handler throws after payment | Seller | Return 500, keep invoice `paid`; retry proof serves once handler works (within the idempotent window; else keep `paid` and allow serving) |
| Reset | Scripts | Rebuild with `resolve-lz` → `deploy` → `fund` → `doctor` |

---

## 12. Performance, cost and limits

- One paid call = 1 Arbitrum tx (`pay`) + 1 LayerZero message + 1 Stellar tx (`lz_receive`). Plus 1 Arbitrum `approve` per agent (once).
- Latency measured end-to-end in `e2e`; expected tens of seconds. Show p50/p90 for the last 10 runs in the dashboard.
- Cost is paid by: agent (Arbitrum gas for `pay`), operator (LayerZero fee from ETH float, USDC vault float until rebalanced). The agent pays no Stellar fee and no LayerZero fee.
- Limits (MVP): one invoice per message; JSON only; one seller app; $0.25 demo price; cap 1 USDC per invoice.
- Batching (stretch ST1) is the answer for small calls.
- **Cost + latency table:** `docs/cost-latency.md` plus the README table. Fill it with real measured numbers from `e2e` runs (columns: Arbitrum gas in ETH, LayerZero fee in ETH, delivery seconds, Stellar fee in XLM, total USD at testnet prices, notes). Never invent numbers.

---

## 13. Testing strategy

### 13.1 Foundry (`contracts-evm/test/`)

Mock `EndpointV2` (records `quote`/`send`, returns a fee, can be set to revert), mock USDC (6 decimals).
1. `pay` pulls the exact amount and marks the invoice used.
2. Second `pay` reverts `InvoiceUsed`; no second message.
3. Zero amount, zero invoice, long seller, paused → revert.
4. Message bytes equal the golden vector for the test inputs.
5. `LowGasFloat` when the float is below fee; fee paid to endpoint; refund handling.
6. `quotePay` matches the mock fee.
7. Owner setters work; non-owner reverts.
8. `withdrawGas` / `withdrawUSDC` only owner; balances move.
9. Reentrancy guard present (malicious USDC mock tries to re-enter `pay`).
10. Events emitted with right fields.

### 13.2 Rust (`contracts-stellar/passport-settlement/src/test.rs`)

Unit tests for decode + settle logic (call the internal settle function with test inputs), plus OApp-level tests where the LayerZero test utils allow:
1. Decode the golden vector; wrong version, wrong length, seller too long, amount overflow → error.
2. Valid settle: USDC moves to seller, `is_paid` true, `get_payment` matches, event emitted.
3. Second settle for the same invoice → `AlreadyPaid`.
4. Amount over cap, zero amount → `InvalidAmount`.
5. Vault too low → `InsufficientVault`; balances unchanged.
6. Paused → `Paused`.
7. Owner `fund` / `withdraw`; non-owner fails.
8. Peer check: message from wrong EID or wrong sender is rejected (OApp test helper if available; otherwise verified in the spike and noted).

### 13.3 vitest (`packages/sdk`, `apps/web`)

- Codec: encode/decode round-trip; matches the golden vector; bad inputs rejected.
- Challenge + proof header encode/decode; x402 v2 shape check.
- Seller logic: 402 on first call; 202 while `is_paid` false; 200 when true with matching seller + amount; 403 on seller/amount/resource mismatch; unknown proof → new 402; idempotent 200 within 15 min; paid handler error path.
- Client: mock fetch + mock chain: 402 → pay → 202 → 202 → 200; timeout exit 1; `--json` output.
- Receipt: status mapping and links.
- Demo run lock + cooldown + daily cap.

### 13.4 Testnet e2e (`scripts/e2e.ts`)

On testnet with real keys:
1. Free call (or a 402 on the API) returns a challenge.
2. Paid call by `passport-fetch` completes: Arbitrum tx, LayerZero delivery, Stellar `payment_settled` (USDC balance of seller changes by `price7`), seller `200`.
3. Repeat the same invoice on Arbitrum → `InvoiceUsed` (script calls and expects revert).
4. Paid invoice can be served again within 15 min (idempotent).
5. Wrong-proof call → 202/402 (no free serve).
6. Print and append all links to `docs/evidence.md`; record latency and fees.
- `e2e` is the release gate. Two passes in a row = MVP is ready.

### 13.5 CI

GitHub Actions: `forge fmt --check` + `forge test`; `cargo fmt -p passport-settlement --check` + `cargo clippy --workspace --all-targets -- -D warnings` + `cargo test`; `npm ci` + `npm run typecheck` + `npm test` + `npm run build`. No secrets needed (mock tests only).

---

## 14. Deployment and operations

### 14.1 Scripts (root `package.json`, npm workspaces)

| Script | What |
|---|---|
| `resolve-lz` | Call LayerZero metadata API; validate EIDs (Arbitrum Sepolia, Stellar 40600) and endpoints; write `deployments/testnet.json` with `resolvedAt`. |
| `build:options` | Build the type-3 options hex for Stellar `lzReceive`; write to deployments. |
| `build:evm` / `build:stellar` | Foundry build / `cargo build --target wasm32v1-none --release -p passport-settlement` (Stellar CLI 25.1.0 rejects Rust 1.91.0). |
| `deploy:evm` | Deploy `PassportRouter`. |
| `deploy:stellar` | Deploy `PassportSettlement`. |
| `set-peers` | Set peers both sides (EVM `setPeer`; Stellar `set_peer`). |
| `fund` | Operator: router ETH float, settlement USDC vault, seller trustline + balance (spike S3 path), demo agent USDC + ETH. Prints faucet hints if balances are short. |
| `doctor` | R14 checks; exit 1 on failure. |
| `e2e` | Full testnet flow + latency/fee logging + evidence. |
| `retry-lz --invoice <id>` | Re-drive a failed message. |
| `demo` | Local: build if needed, start the app, print URL. |
| `test` | vitest + forge test + cargo test (as available). |

### 14.2 Hosting

- One Node process with a persistent disk (Railway, Fly.io, Render, or a small VPS). **Do not use a serverless host with an ephemeral filesystem.** SQLite needs a disk, and the demo run takes 10–90 s.
- Host env: `HOSTED_DEMO=1`, `DEMO_AGENT_PRIVATE_KEY`, `PUBLIC_URL`, `DATA_DIR`, RPC URLs. No deploy keys or owner keys on the web host except the demo agent key (Arbitrum-only, funded with small test amounts). `fundGas` / vault top-ups are done from the operator machine, not the host.
- Health endpoint `/api/health` used by the host and by `doctor --remote <url>`.
- Rate limit the demo endpoint: lock + 20 s cooldown + `DEMO_DAILY_RUNS` cap. If the agent wallet runs low, the button returns a clear "demo paused: low test funds" message.

### 14.3 Verification and evidence

- Verify the router source on Arbiscan (Arbitrum Sepolia) or Sourcify (via Foundry `forge verify-contract`). Put links in README.
- Verify the Stellar WASM with `stellar contract verify` if supported for the deployed build. Put links/evidence in README.
- `docs/evidence.md`: date, flow, Arbitrum tx, LZ GUID/scan link, Stellar tx, explorer links, latency, fees.
- `docs/spikes.md`: S1–S7 results with exact commands, versions, addresses, and go/no-go outcome.
- `docs/cost-latency.md`: measured table.
- `docs/security.md`: the trust model from §10.

---

## 15. Cost and latency table (fill with measured values)

| Run | Date | Arbitrum gas (ETH) | LZ fee (ETH) | Delivery (s) | Stellar fee (XLM) | End-to-end (s) | Notes |
|---|---|---|---|---|---|---|---|
| e2e-1 | | | | | | | |
| ... | | | | | | | |

- Measure with `e2e.ts` (record timestamps at: Arbitrum tx sent, Arbitrum tx confirmed, Stellar tx first seen, served).
- Report units and sources in the README. Do not estimate as measured.

---

## 16. Spikes and gates

### 16.1 Spikes (do these first; record in `docs/spikes.md`)

| # | Question | Spike | Timebox | Fallback |
|---|---|---|---|---|
| S1 | Can a Soroban contract using LayerZero Stellar crates be built (SDK pinned by crates), deployed on testnet, and receive a message? | Build a "hello" OApp; deploy; check `endpoint()` matches the registry endpoint. | 6 h (day 1 AM) | Axelar GMP check (max 4 h) or **stop and ask the human**. |
| S2 | Can `PassportRouter` on Arbitrum Sepolia send a message with the right options and native fee? | Resolve registry; deploy a tiny sender; set Stellar peer; send "hello"; see it on LayerZero Scan and in the Stellar OApp. | 4 h | Same as S1. |
| S3 | How do we get testnet USDC on Stellar and into the settlement vault? | Find a faucet or buy test USDC with test XLM (Aquarius/Soroswap); add a seller trustline; transfer from contract. | 2 h | Use the x402 default testnet USDC; document exact steps. |
| S4 | x402 v2 headers and proof shape | Read the transport spec; implement encode/decode; self-test 402 → proof → 200 with mocks. | 2 h | Follow the spec's `PaymentRequired`/`PaymentPayload` shapes; record what we used. |
| S5 | Arbitrum Sepolia keys and faucets | Circle faucet USDC + Arbitrum Sepolia ETH; approve + `pay` on a dummy contract. | 1 h | — |
| S6 | Testnet delivery latency and failed-message retry | Measure 5 deliveries; force one failure (pause settlement); test the retry path. | 2 h (day 2) | Document the exact manual retry steps. |
| S7 | Reset drill | Confirm `doctor` detects a stale deployment and scripts rebuild it. | 1 h (day 6) | — |

**Hard gate (end of day 2):** a real payment flows from Arbitrum Sepolia to the seller's Stellar address with a LayerZero message, a settlement tx and a seller `200`. If not green, the human decides: continue with a smaller scope (risky) or stop. Do not continue silently.

### 16.2 Open technical questions to resolve in spikes

- Exact LayerZero Stellar crate versions, the `Address` parse call, and the test helpers available.
- Exact `EndpointV2` struct fields (`MessagingParams`, `MessagingFee`, `MessagingReceipt`) on Arbitrum Sepolia.
- Whether `send` needs `receiver` set to the Stellar peer or zero.
- Exact options hex for a Stellar `lzReceive` with enough gas.
- LayerZero Scan URL format for Arbitrum Sepolia → Stellar messages.
- Whether a stuck message can be retried by anyone or only by the executor; exact call.

---

## 17. Stretch designs (not in the MVP)

- **ST1 Batching:** router `payBatch(invoiceIds[], seller[], amounts[])`; message carries N invoices; settlement loops. Saves fee and latency per call.
- **ST2 No-change seller proxy:** a Passport-hosted proxy that receives an EVM-paid invoice and pays the seller's official Stellar x402 challenge with a Passport Stellar payer account (standard x402 client + facilitator). Needs the official Stellar x402 client flow and a treasury payer.
- **ST3 CCTP refill:** `scripts/refill-cctp.ts` burns collected Arbitrum Sepolia USDC via Circle CCTP to a Stellar treasury address, then `fund`s the vault. Uses the same CCTP flow that Cubby proved on Arbitrum Sepolia → Stellar testnet.
- **ST4 Ethereum Sepolia:** add a second EVM chain config and peer; the router is chain-agnostic.
- **ST5 Gasless payment:** agent signs EIP-2612 permit; an operator relayer calls `payWithPermit`; the agent needs no ETH.

None of these are claimed in the README unless they pass testnet tests.

---

## 18. Document map

- `PRD.md` — what, who, scope, requirements, score moves, timeline.
- `ARCHITECTURE.md` — this file.
- `ARCHITECTURE_ESSENTIALS.md` — the short, must-know outline.
- `project_structure.md` — repo tree and file map.
- `AGENTS.md` — working agreement for coding agents.
- `CLAUDE.md` — same agreement for Claude Code (kept in sync).
