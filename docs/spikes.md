# Spikes and gates

**Status:** in progress — started December 21, 2026.
**Rule:** never invent hashes or links. Add real results only.

## Environment (measured Dec 21, 2026)

| Tool | Version |
|---|---|
| Node.js | 24.22.1 |
| Rust | 1.91.0 (`wasm32v1-none` target) |
| Stellar CLI | 25.1.0 |
| Foundry | forge 1.5.1-stable |
| LayerZero Stellar crates | `@layerzerolabs/*-stellar-contracts` 4.0.28 (npm), `soroban-sdk` 25.1.1, `soroban-sdk-macros` pinned to 25.1.1 |

Note: the doc example toolchain is Rust 1.90.0 and Stellar CLI 30.0.1. With
crates 4.0.28, `soroban-sdk` pulls `soroban-sdk-macros` 25.3.1, which needs
Rust 1.91.0. We use Rust 1.91.0 and Stellar CLI 25.1.0 (the version the
LayerZero Stellar quickstart asks for).

Product crate notes (`contracts-stellar/passport-settlement`, Dec 21, 2026):
- Vendored LayerZero crates live in `contracts-stellar/dependencies/` (gitignored).
  Fetch them with `cd contracts-stellar && npx build-utils-rust resolve --cwd . --cargo-dir .`.
- `Cargo.lock` pins `soroban-sdk-macros` 25.1.1 and `ed25519-dalek` 2.2.0.
  `ed25519-dalek` 3.0.0 breaks the `soroban-env-host` 25.0.1 testutils build
  with `rand` 0.8 (`ChaCha20Rng: CryptoRng` trait bound error).
- Stellar CLI 25.1.0 refuses `stellar contract build` on Rust 1.91.0
  ("use a rust version other than ... 1.91.0"). Build the WASM with
  `cargo build --target wasm32v1-none --release -p passport-settlement`
  (`passport_settlement.wasm`, 55,273 bytes on Dec 21, 2026).
- Unit tests use a mock LayerZero endpoint that records `clear()`. The golden
  vector test uses a small SEP-41 mock token because the golden seller is a
  `G...` account and the real Stellar Asset Contract requires a trustline for
  account addresses. Other tests use the real SAC with contract seller
  addresses.

## LayerZero registry (resolved Dec 21, 2026)

Source: `https://metadata.layerzero-api.com/v1/metadata/deployments`

| Chain | EID | EndpointV2 | SendUln302 | Executor |
|---|---|---|---|---|
| Base Sepolia (`basesep-testnet`) | 40245 | `0x6edce65403992e310a62460808c4b910d972f10f` | `0xc1868e054425d378095a003ecba3823a5d0135c9` | `0x8a3d588d9f6ac041476b094f97ff94ec30169d3d` |
| Arbitrum Sepolia (`arbsep-testnet`) | 40231 | `0x6edce65403992e310a62460808c4b910d972f10f` | `0x4f7cd4da19abb31b0ec98b9066b9e857b1bf9c0e` | `0x5df3a1cebbd9c8ba7f8df51fd632a9aef8308897` |
| Stellar testnet (`stellar-testnet`) | 40600 | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` | `CCMLPCAWCPIIMXOHJJKU3NZLOFTT2O6QTB2UUFPN6SEHLK35QRHVKKMB` (`receiveUln302` / `sendUln302`) | `CCAVZ7ESAV3PDJ6PISRCXVZCXFFH4NGI7K7MVMZZDR33LC5AD3UPZATT` |

Checked on chain: `EndpointV2.eid()` on Base Sepolia returns `40245`, on
Arbitrum Sepolia returns `40231`, on Stellar testnet returns `40600`.

## S1 — LayerZero Stellar OApp hello

**Question:** can a Soroban OApp built with the LayerZero Stellar crates deploy
on Stellar testnet?

**Result: done — build, deploy and receive work. Delivery is proven in S2
(below).**

- Spike crate: `contracts-stellar/hello-spike` (temporary, not product code).
- Build: `cargo build --target wasm32v1-none --release` produced
  `passport_hello_spike.wasm` (44,191 bytes).
- Deploy transaction: https://lab.stellar.org/r/testnet/contract/CBYGOYOTKHMQU2T3V4WZTZZKAV576S7HM7VI3BL4JITJ5IDGQKPPFMHN
- Contract: `CBYGOYOTKHMQU2T3V4WZTZZKAV576S7HM7VI3BL4JITJ5IDGQKPPFMHN`
- Constructor args: `owner` and `delegate` = spike deployer
  `GA5IDCSW7CHMMLUFHBYMJBRS5ENJ3AGBHOKS743BYDVSAUL22AHGX3O`,
  `endpoint` = `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV`.
- Deployer funded by friendbot (Stellar testnet XLM).
- Contract ID as LayerZero peer bytes32:
  `0x706761d351d90a6a7baf2d99e72a057bff4be767ea8d857c4a269ea066829ef2`.

**Useful facts learned:**
- The LayerZero Stellar crates are not on crates.io. Use the npm packages
  `@layerzerolabs/*-stellar-contracts` and vendor them into the crate with
  `npx build-utils-rust resolve --cwd . --cargo-dir <crate>`.
- The crate needs `utils = { path = "dependencies/common-utils-stellar-contracts" }`
  because the macros expand to code that refers to `utils`.
- Pin `soroban-sdk-macros` to 25.1.1 so it matches `soroban-sdk` 25.1.1.

## S2 — EVM sender to Stellar

**Question:** can an EVM contract send a message that executes on the Stellar
OApp?

**Status: Base Sepolia is blocked by LayerZero; the proof passed on Arbitrum
Sepolia → Stellar testnet on Dec 21, 2026. The product EVM source chain is now
Arbitrum Sepolia (doc change applied; see below).**

### S2 on Arbitrum Sepolia (proof passed)

- Temporary spike deployer: `0x963E101679acc141028B2DE3f7FbB1C29bdAd673`.
  Key is outside the repo (`~/.config/passport/arb-spike-evm-key`), not committed.
  Funded with 0.01 ETH from the OpenFaucet proof-of-work faucet (claim tx
  `0xb3a638796213d84abec1a0c66ea0ab9fa01c7657e196239bcdd7939dab30720d`).
- Arbitrum Sepolia does not need custom LayerZero config for Stellar EID `40600`:
  - `EndpointV2.defaultSendLibrary(40600)` = `0x4f7c…9C0E` (SendUln302).
  - Default send ULN config: confirmations `5`, required DVN
    `0x53f488E93b4f1b60E8E83aa374dBe1780A1EE8a8` (LayerZero Labs), no optional DVNs.
  - Stellar default receive ULN config for EID `40231`: confirmations `5`, required
    DVN `CB7EWGPRGD3R3CD2DIYIVXMOEFDINVBGBFFQLFMEMXFWJFJIMHA7ZLSA` (LayerZero Labs,
    hex payload `0x7e4b19f130f71d887a1a308add8e214686d426094b05958465cb64952861c1fc`),
    no optional DVNs.
- Stellar `HelloSpike` peer for EID `40231` was set to the padded `HelloSender`
  address.

Attempt 1 — `lzReceive` gas 200,000 (options
`0x00030100110100000000000000000000000000030d40`):

| Item | Value |
|---|---|
| HelloSender | `0x41399fc273321079e0BF4d83A49a000707561116` |
| Deploy tx | `0x6c871bc77bb4461edd67e5f2041551b9898aac26d5b75481f3052262111bbf79` |
| Stellar `set_peer` tx | `bba9abcdf65eab196d15d554106928ba8114fe21e050e11aa7b60ac8ed8195b5` |
| `sendHello("hello")` tx | `0xb5e9cc7ebc9b9f9e4815f568aca20e3c0eec16101a82d77e32e4d0abd97bb141` |
| LayerZero GUID | `0x08dc7564447ff46026bc6069fb9f5e0c0fe4215c8c9282e2e9bc536f04b1841f` |
| Result | DVN and sealer succeeded; destination execution reverted: `Gas limit exceeded: simulated 2014937 stroops > profiled 2000095 stroops` |
| Failed delivery txs | `92dd5661599325a380276d6252d65b6371896ac681e8e78b67076b98156bd63a`, `aeb0af817462f7512d59bafc91d22f5b544e841e7c172acad48479497fc262dd` |

Lesson: 200,000 gas is too low for this Stellar OApp. The message stayed
undelivered and retryable. `HelloSender` stores options in the constructor, so
we deployed a new sender with 500,000 gas.

Attempt 2 — `lzReceive` gas 500,000 (options
`0x0003010011010000000000000000000000000007a120`):

| Item | Value |
|---|---|
| HelloSender | `0xCc74BedBc6c56dB0DCF00087df10cdaba3249595` |
| Deploy tx | `0x2d2b9bc2ab3218798b784ddac4222fbda4fe27cc0939116c08a11844851457f6` |
| Stellar `set_peer` tx | `f056dbc087d2c7fe83eb4b97c0e232a490a9f2a6bc14a0f638b558aad6bbb8d1` |
| `sendHello("hello")` tx | `0xeabb74e7e933ffd374b601559df3a649aaadfc30f3033800c47b150440b55dab` |
| Quoted fee | `20197645951934` wei (0.0000201976 ETH) |
| LayerZero GUID | `0xb566713b5d249707914c075b12fbcc44e9e946ebe9c54674239d00eb63f55307` |
| LayerZero Scan | https://testnet.layerzeroscan.com/tx/0xeabb74e7e933ffd374b601559df3a649aaadfc30f3033800c47b150440b55dab |
| Source tx | https://sepolia.arbiscan.io/tx/0xeabb74e7e933ffd374b601559df3a649aaadfc30f3033800c47b150440b55dab |
| Stellar delivery tx | `8a7bc12e2766a03c6123ce2affc6d94bf36db28c0e8e60988fcbd09360eb5443` (ledger `6367154`) |
| Stellar delivery link | https://stellar.expert/explorer/testnet/tx/8a7bc12e2766a03c6123ce2affc6d94bf36db28c0e8e60988fcbd09360eb5443 |
| Latency | 28 s (source block 1797859399 → Stellar ledger 1797859427) |
| Result | LayerZero Scan status `SUCCEEDED`; DVN and sealer `SUCCEEDED` |
| Stellar `count()` | `1` |
| Stellar `last()` | `[40231, 0x000000000000000000000000cc74bedbc6c56db0dcf00087df10cdaba3249595, 0xb566713b5d249707914c075b12fbcc44e9e946ebe9c54674239d00eb63f55307, "hello" (hex 68656c6c6f)]` |

**Doc change applied (Dec 21, 2026):** the product docs now fix the EVM source
chain as Arbitrum Sepolia: chainId `421614`, network `eip155:421614`, LayerZero
EID `40231`, EndpointV2 `0x6edce65403992e310a62460808c4b910d972f10f`, and
Arbitrum Sepolia USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` (6 dp).
USDC address source: Circle USDC contract addresses page
(https://developers.circle.com/stablecoins/usdc-contract-addresses), checked
Dec 21, 2026.

Updated files: `ARCHITECTURE_ESSENTIALS.md`, `ARCHITECTURE.md`, `PRD.md`,
`AGENTS.md`, `CLAUDE.md`, `project_structure.md`, `deployments/testnet.json`,
`.env.example`.

Base Sepolia remains blocked by LayerZero for Stellar EID `40600`; it is not the
product EVM source chain.

### S2 on Base Sepolia (blocked)

Done on Dec 21, 2026:

- Spike contract: `contracts-evm/src/HelloSender.sol`. Builds with `forge build`.
- Sender deployer address: `0xE7D73d4fe8De63998D87043c39094Cd35911d504`.
  Funded with 0.005 ETH from a faucet (funding tx
  `0xb0d0ec2afde61df369ecdaf4d9a59c4d01065043eead2abd263565681f282efc`).
- `HelloSender` deployed to Base Sepolia at
  `0xEb0a241aF5Bbe8C8778f2226D75c707A9fe8ff0b`
  (tx `0x2134485b47dfdbdc70621081b9a826df66e2b35c381e68e682ab67fcacfe2d78`).
  Constructor: endpoint `0x6edce65403992e310a62460808c4b910d972f10f`,
  Stellar EID `40600`, receiver = Stellar peer bytes32 above,
  options `0x00030100110100000000000000000000000000030d40` (type-3 `lzReceive`, 200,000 gas).
- Stellar `set_peer` called with EID `40245` and the `HelloSender` address
  left-padded to 32 bytes (`0x000000000000000000000000eb0a241af5bbe8c8778f2226d75c707a9fe8ff0b`).
  Stellar tx `0e193e5aa220f4e3b5ba9756e47700cbc121391157a093a94898ae0f23a3cf66`.

Blocker found before sending:

- `quoteHello(bytes("hello"))` on `HelloSender` reverts with
  `LZ_DefaultSendLibUnavailable()` (selector `0x6c1ccdb5`).
- Base Sepolia EndpointV2 `defaultSendLibrary(40600)` is the zero address.
  `defaultSendLibrary(40231)` (Arbitrum Sepolia) returns the send library, so the
  zero value is specific to EID `40600`.
- Base Sepolia `SendUln302` (`0xC1868e054425D378095A003EcbA3823a5D0135C9`)
  returns `isSupportedEid(40600) = false` (true for `40231` and `40245`).
  In ULN302, "supported" means a default ULN config with at least one DVN is set;
  only the library owner (`0x3c2E7425Bb364936786Df70d43ebc946f65A195E`) can set it
  with `setDefaultUlnConfigs`.
- Checked the other EVM testnets: Ethereum Sepolia (`0xcc1ae8cf…`, EID `40161`)
  and Arbitrum Sepolia (`0x4f7cd4da…`, EID `40231`) return
  `isSupportedEid(40600) = true`.
- On Stellar, the receive library (`CCMLPCAWCPIIMXOHJJKU3NZLOFTT2O6QTB2UUFPN6SEHLK35QRHVKKMB`)
  returns `is_supported_eid(40245) = true`. The gap is on the Base Sepolia send side.
- We cannot call the owner-only function that would enable the pathway.

Next steps once LayerZero enables the Base Sepolia pathway: set the send library
and ULN config (or rely on defaults), call `sendHello(bytes("hello"))`, and
check `count()` and `last()` on Stellar.

## S3 — Stellar test USDC, trustline and vault funding

**Result: done — test USDC was bought on the Stellar DEX and the settlement
vault was funded (Dec 22, 2026).**

- Seller for the gate: the Stellar owner `GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26`
  (test XLM from Friendbot: 10,000 XLM).
- Trustline (`change-trust --line USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`):
  Stellar tx `1ae300d52f8ed887b6f2079eb0b77cd613b4adc5bed36dcd37fb037360af9ad5`.
- DEX swap (`stellar tx new path-payment-strict-send`, native XLM -> USDC):
  Stellar tx `ac336c94da677332d51a7872bcb54437ded29d764339f1997bc04650c06dfdb7`.
  The script sent 1000 XLM and received about 2142.55 USDC (order book ask size).
  Known limit: `scripts/fund.ts` takes whole asks, so it buys more USDC than the
  vault target when the first ask is large.
- Vault funding (`fund --amount7 100000000`, 10 USDC): Stellar tx
  `9b8714de409b41046252db9ee74b96a94d3d76d3dbd3279fc738eef9abb5236f`.
  Vault balance after funding: `100000000` (10 USDC).
- Recipe for a reset: run `npm run fund`. It adds the trustline, swaps test XLM
  to test USDC when the owner is short, and moves up to 10 USDC into the vault.

## S5 — Product OApp gas options

**Result: done — the settlement needs a `lzReceive` gas option of 2,000,000.**

The simple S2 hello OApp worked with 500,000 gas. `PassportSettlement` does more
work (codec, StrKey check, USDC transfer, storage), so the executor rejected
smaller options:

| `lzReceive.gas` | Options hex | Result |
|---|---|---|
| 500,000 | `0x0003010011010000000000000000000000000007a120` | Failed: simulated 2,956,552 stroops > profiled 2,302,242 (Arb tx `0xbc14db0c99013c33abf5d6948819ba26bc11487a1ec33af79be9136ba94e871a`, GUID `0xd63828bb6cd147369a3ffa9f8e6b9aed68f5e587393453e58a9dd32351ad9b62`) |
| 1,000,000 | `0x000301001101000000000000000000000000000f4240` | Failed: simulated 2,958,024 stroops > profiled 2,802,242 (Arb tx `0xed8aef4d8889bf77a028cc72dd3481ae8a417afc5a173c2384a9c8a0eab13f50`, GUID `0x0467408a64607c00543d25271e4d8d7035c0d71c2013fb17bd7d610d532dd1bc`) |
| 2,000,000 | `0x000301001101000000000000000000000000001e8480` | Succeeded (gate payment below) |

- `setOptions` tx for 1,000,000: `0x3801c53defbcf3b7666a0d3c0db9522540fdf4b1c17c642629279d8a88ca4b24`.
- `setOptions` tx for 2,000,000: `0xd8485ea803e3dc640aa1b4654b4b1a9500dbd8b43bb32665d56ec8c931fb7e8d`.
- `deployments/testnet.json` now stores `0x000301001101000000000000000000000000001e8480`.
- The two failed messages are still undelivered and retryable. Their 0.5 USDC
  is held by the router and can be withdrawn by the owner.
- **Dec 22, 2026 follow-up (hosted demo):** Stellar testnet fees rose sharply
  around 09:50 UTC. A 2,000,000 gas message was rejected by the executor with
  `Gas limit exceeded: simulated 13919377 stroops > profiled 3802242 stroops`
  (second attempt: 26,751,710 stroops). The owner raised the option to
  100,000,000 gas (`0x00030100110100000000000000000000000005f5e100`, Arb tx
  `0x675e235d4300f58a3fa3c9a09bc0d159d1a7bfadd16ac2b946836230ff7c88df`).
  The next hosted payment settled in 44 s; the Stellar delivery tx paid
  21,872,190 stroops.   The failed message (`0xe430cb44...`) was later delivered
  by a manual `lz_receive` call from the Stellar owner with the verified GUID
  and payload (Stellar tx `88889078...`, see `docs/evidence.md`). LayerZero Scan
  then changed the message to `DELIVERED`.
- **Dec 22, 2026 follow-up 2 (e2e run 1, about 11:16 UTC):** the surge rose again.
  A payment with the 100,000,000 gas option failed executor simulation with
  `Gas limit exceeded: simulated 226636623 stroops > profiled 101802242 stroops`
  (invoice `0x4cf9b003...`, Arb tx `0xaa1459fa...`, block 6382912). The owner
  raised the option to 200,000,000 gas (`0x0003010011010000000000000000000000000bebc200`,
  Arb tx `0xf986f1a11e9665e75250a02e1ee7361655b874163feb7e3ea50912fc0edc1104`),
  which quotes 0.0018548 ETH per payment, and topped up the router float by
  0.001 ETH (Arb tx `0x048c4a72290258d22e2f538cfd7f5e67eae244f356da21809cbf6bb6ff015fc1`).
  The stuck message was delivered by a manual `lz_receive` call from the
  Stellar owner at 11:29:52 UTC (Stellar tx `d2cbac752fe1b0d604758e2682d1cf3e039cf7e4e6724bc0fadfb6ad839b58bc`,
  fee 144,584,643 stroops = 14.46 XLM). LayerZero Scan then showed `DELIVERED`.
  Lesson: the Stellar fee surge moves fast; the gas option is an owner lever and
  a failed executor simulation leaves the payment in the router until a retry.
- **Dec 22, 2026 follow-up 3 (e2e, fee surge continued):** the surge kept rising.
  Executor simulations for new messages needed 276,773,863 stroops (with the
  200,000,000 gas option, profiled 201,802,242), then 397,512,858 stroops (with
  the 350,000,000 gas option, profiled 351,802,242). Each failure left the
  invoice `proof_received` in the seller and its 0.25 USDC in the router.
  Manual `lz_receive` calls from the owner delivered those messages (Stellar
  fees 20.38 XLM and 23.78 XLM; see `docs/evidence.md`). The owner raised the
  option to 700,000,000 gas (`0x00030100110100000000000000000000000029b92700`,
  tx `0x85d691dead652e184e5b2c0476e4e59f9fa810f3529be2ca20ec66a7450e324d`,
  quote 0.00647384 ETH per payment) and funded the float with two OpenFaucet
  proof-of-work claims (0.038 ETH total). With that option the executor
  delivered both final `npm run e2e` runs in a row: Stellar delivery fee
  231,279,615 stroops = 23.13 XLM each, paid -> settled 33 s and 28 s,
  end-to-end 39.2 s and 32.9 s. Lesson: during a Stellar surge the owner must
  raise the gas option (which raises the LayerZero native fee) and must retry
  stuck messages by hand; one fixed option is not enough. The hand retry is
  now automated: `npm run retry-lz -- --invoice <invoiceId>` (or
  `--tx <arbTxHash>`) verifies `inbound_payload_hash` against the LayerZero
  Scan proof hash and calls `lz_receive` from the owner
  (`scripts/retry-lz.ts`). Tested on delivered messages and in a local
  simulation (mock Scan API + stub `stellar` CLI); a real new stuck message
  has not been delivered by the script yet.

## Day-2 gate — passed (Dec 22, 2026)

- PassportRouter (Arbitrum Sepolia): `0xe2c21c28542aef3709c57f18d4286b492a42b0ad`
  (deploy tx `0xe9ffc501040ec7429b00559fb3853d0055bee615a9e20ad2e18710f8e8dc9326`).
- PassportSettlement (Stellar testnet): `CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4`
  (deploy tx `eaf870239b2347b2eb395f1bb9781273e05c01930322bb512cf88a8bf4e50b70`).
- Peers: EVM `setPeer` tx `0x0959cc52d9680163cf4f30f1f9d2e425023e54417cdc2cc01d7a073489696cd3`;
  Stellar `set_peer` tx `3b7a12782729af8b2c61d7a42a4122cf7d6cb0b4b2e3d7703eb2ea2c5bce2f3b`.
- Funding: router float 0.005 ETH; seller trustline; vault 10 USDC
  (`npm run fund`).
- Payment: invoice `0x3a61a3f675e78ad76a3e7b525de54ab1095eae7d1679a8247dc6635199e66df3`,
  0.25 USDC from demo agent `0x449FE2D2c2f40223Ca2F9AF1e181b58D7307bD1c`.
- Arbitrum tx: `0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65`
  (https://sepolia.arbiscan.io/tx/0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65).
- LayerZero Scan: https://testnet.layerzeroscan.com/tx/0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65.
- Result: `is_paid` true after 31 s; seller USDC +0.25 (2142.549877 -> 2142.799877);
  vault 10 -> 9.75 USDC. Full line in `docs/evidence.md`.
- Note: the Stellar seller received about 2142 USDC from the S3 swap, so the
  gate seller balance is large. Use a fresh seller or smaller swap for the demo.

## S4, S6, S7

Not started.
