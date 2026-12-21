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

## LayerZero registry (resolved Dec 21, 2026)

Source: `https://metadata.layerzero-api.com/v1/metadata/deployments`

| Chain | EID | EndpointV2 | SendUln302 | Executor |
|---|---|---|---|---|
| Base Sepolia (`basesep-testnet`) | 40245 | `0x6edce65403992e310a62460808c4b910d972f10f` | `0xc1868e054425d378095a003ecba3823a5d0135c9` | `0x8a3d588d9f6ac041476b094f97ff94ec30169d3d` |
| Stellar testnet (`stellar-testnet`) | 40600 | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` | `CCMLPCAWCPIIMXOHJJKU3NZLOFTT2O6QTB2UUFPN6SEHLK35QRHVKKMB` (`receiveUln302` / `sendUln302`) | `CCAVZ7ESAV3PDJ6PISRCXVZCXFFH4NGI7K7MVMZZDR33LC5AD3UPZATT` |

Checked on chain: `EndpointV2.eid()` on Base Sepolia returns `40245`.

## S1 — LayerZero Stellar OApp hello

**Question:** can a Soroban OApp built with the LayerZero Stellar crates deploy
on Stellar testnet?

**Result: part 1 done — build and deploy work. Delivery is not yet tested.**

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

## S2 — Base Sepolia sender to Stellar

**Question:** can a Base Sepolia contract send a message that executes on the
Stellar OApp?

**Status: blocked — LayerZero has not enabled the Base Sepolia → Stellar testnet pathway.**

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

Possible ways forward (need a human decision):

1. Ask LayerZero to set the default ULN config for `40600` on Base Sepolia.
2. Run the S2 proof from Ethereum Sepolia or Arbitrum Sepolia (both supported by
   LayerZero for Stellar testnet), then move back to Base Sepolia if LayerZero
   enables it.
3. Do the 4-hour Axelar GMP check named in `ARCHITECTURE.md`, or stop.

Next steps once the Base Sepolia pathway works:
  1. Set the send library and ULN config on Base Sepolia (or rely on defaults if
     LayerZero enables them).
  2. Call `sendHello(bytes("hello"))`, then check `count()` and `last()` on
     Stellar. Add the tx hashes and LayerZero Scan link here.

## S3–S7

Not started.
