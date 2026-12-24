# Measured cost and latency

All values below are measured on testnet (Arbitrum Sepolia + Stellar testnet) from `npm run e2e` and `npm run gate:pay` runs. They are observations, not predictions: LayerZero delivery fees and Stellar fees change with network load.

## End-to-end runs (`npm run e2e`)

Each row is one full flow: 402 challenge -> 0.25 USDC `pay()` on Arbitrum Sepolia -> LayerZero delivery -> Stellar settlement -> 200 report, plus duplicate invoice rejection, idempotent paid retry and wrong proof rejection. The two rows below are two runs in a row on the hosted seller (2026-12-22).

| Date (UTC) | Run | Arb gas fee (ETH) | LZ fee (ETH) | Paid to settled (s) | Stellar fee (XLM) | End-to-end (s) | Links |
|---|---|---|---|---|---|---|---|
| 2026-12-22 12:33 UTC | hosted run 1 (web-production-809eb8a8.up.railway.app) | 0.000006919 | 0.00647384 | 33 | 23.1279 (231279615 stroops) | 39.2 | [Arb](https://sepolia.arbiscan.io/tx/0x9234a74c26a9b59f018edb019f98a5773e46226760d088d0bb62f0115ad42ba9) [LZ](https://testnet.layerzeroscan.com/tx/0x9234a74c26a9b59f018edb019f98a5773e46226760d088d0bb62f0115ad42ba9) [Stellar](https://stellar.expert/explorer/testnet/tx/5ed0d896c6032917d17ea220aedb61ff8dd040a961846fa38a56241310fe2c45) |
| 2026-12-22 12:34 UTC | hosted run 2 (web-production-809eb8a8.up.railway.app) | 0.000006915 | 0.00647384 | 28 | 23.1279 (231279615 stroops) | 32.9 | [Arb](https://sepolia.arbiscan.io/tx/0x03d36f0cfcf1a1b7a959a0328b7ed3a094d95419040db461fb0fa4eb46758d3d) [LZ](https://testnet.layerzeroscan.com/tx/0x03d36f0cfcf1a1b7a959a0328b7ed3a094d95419040db461fb0fa4eb46758d3d) [Stellar](https://stellar.expert/explorer/testnet/tx/eea71d51db2156390ac0029c000d8641ae91a76123273ffaf34b5e1ef659a9b3) |
| 2026-12-22 13:33 UTC | clean-clone e2e (web-production-809eb8a8.up.railway.app) | 0.000008034 | 0.00647384 | 41 | 31.0399 (310399761 stroops) | 46.2 | [Arb](https://sepolia.arbiscan.io/tx/0x0162cd96964af8a6817640e6a3f4d326d15f227b250434734e2de95ea247196e) [LZ](https://testnet.layerzeroscan.com/tx/0x0162cd96964af8a6817640e6a3f4d326d15f227b250434734e2de95ea247196e) [Stellar](https://stellar.expert/explorer/testnet/tx/f1d8dd120b68d1e039587fc3dddce39a0ebcf2fcf8b4db1df7c8e4b9a9145ce1) |
| 2026-12-23 20:40 UTC | e2e (web-production-809eb8a8.up.railway.app) | 0.000007486 | 0.00647384 | 20 | 0.5553 (5553968 stroops) | 26.7 | [Arb](https://sepolia.arbiscan.io/tx/0xdc8a5af19bd46db3e3842ff6850915b82f32a66a4b861ba31bbb16a4551ec879) [LZ](https://testnet.layerzeroscan.com/tx/0xdc8a5af19bd46db3e3842ff6850915b82f32a66a4b861ba31bbb16a4551ec879) [Stellar](https://stellar.expert/explorer/testnet/tx/98f5dd45d8ad8ceddfae03603967b64a063143937e207c4f062f1636e32218e0) |
| 2026-12-24 12:25 UTC | hosted demo button run (web-production-809eb8a8.up.railway.app) | 0.000006915 | 0.00647384 | 16 | 0.0177 (176614 stroops) | 30 | [Arb](https://sepolia.arbiscan.io/tx/0x6ed8a2a192c30b44ae9a610c976ca20b21446117535f4a4dfee4453a68d0785d) [LZ](https://testnet.layerzeroscan.com/tx/0x6ed8a2a192c30b44ae9a610c976ca20b21446117535f4a4dfee4453a68d0785d) [Stellar](https://stellar.expert/explorer/testnet/tx/1b9c8d26b27125eb628d41f70e748348967a255dffba6a6be7a7a4e30cd63e5f) |
| 2026-12-24 20:26 UTC | hosted demo run on passport402.up.railway.app | 0.00000689 | 0.00647384 | 1 | 0.0177 (176614 stroops) | 28 | [Arb](https://sepolia.arbiscan.io/tx/0xf006843cfcd5582a07b98d16d22cb4fc26baa549d7f410b926a10c1991dc4f05) [LZ](https://testnet.layerzeroscan.com/tx/0xf006843cfcd5582a07b98d16d22cb4fc26baa549d7f410b926a10c1991dc4f05) [Stellar](https://stellar.expert/explorer/testnet/tx/93bdf168a38d65e542075009e89030687bb2bd7b68e46dacdc4f55ba22ec851e) |
<!-- e2e-rows -->

## Notes on the columns

- **Arb gas fee**: paid by the agent on Arbitrum Sepolia (`gasUsed * effectiveGasPrice` of the `pay()` transaction). The agent pays no Stellar fee. The two final runs cost 0.000006919 and 0.000006915 ETH; the earlier day-2 gate cost 0.00000679 ETH.
- **LZ fee**: paid by `PassportRouter` from its ETH float (`ethFloat` before minus after). This is the LayerZero native fee for the payment message. It depends on the `lzReceive` gas option set by the owner. During the Dec 22 Stellar testnet fee surge the owner raised the option several times: 100,000,000 gas quoted 0.0009310 ETH, 200,000,000 quoted 0.0018548 ETH, 500,000,000 quoted 0.0046262 ETH, 350,000,000 quoted 0.0032405 ETH, and 700,000,000 (the final setting) quoted 0.00647384 ETH per payment. The final two runs used the 700,000,000 setting.
- **Paid to settled**: paid confirmation on Arbitrum (`passportFetch` `paid` event) to the Stellar settlement transaction close time (Horizon `created_at`, whole seconds, so ±1 s). A `202` from the seller during this window means "paid on Arbitrum, not settled on Stellar yet".
- **Stellar fee**: fee charged for the settlement transaction, in XLM (1 XLM = 10,000,000 stroops). On the normal LayerZero path the LayerZero executor account submits `lz_receive` and pays this fee: 231,279,615 stroops = 23.13 XLM on each final run. On a manual `lz_receive` retry the contract owner pays it. Manual retries during the day cost 75,198,570 stroops (7.52 XLM), 144,584,643 stroops (14.46 XLM), 203,791,511 stroops (20.38 XLM) and 237,797,537 stroops (23.78 XLM); all are linked in `docs/evidence.md`.
- **End-to-end**: `challenged` to `served` in `passportFetch` (402 challenge, payment confirmation, LayerZero delivery, Stellar settlement, 200 body). The seller app caps the paid wait at 180 s in `passportFetch` and 300 s in the challenge (`maxTimeoutSeconds`). The two final runs took 39.2 s and 32.9 s; `challenge -> paid` was 1.5 s and 1.6 s.
- **Seller +0.25 USDC**: Stellar USDC (7 dp) increase at the seller account; the settlement contract vault decreases by the same amount. The agent pays 0.25 USDC (6 dp) on Arbitrum Sepolia.

## Failed deliveries and retries (cost note)

When the LayerZero executor simulation fails during a Stellar fee surge, the Arbitrum `pay()` transaction still succeeds: the agent pays 0.25 USDC and the router pays the LayerZero native fee from its float, but the Stellar settlement message is not delivered. The invoice stays `proof_received` at the seller and its 0.25 USDC stays in the router (`usdcCollected`). Delivery then needs a manual `lz_receive` from the contract owner (owner pays the Stellar fee) or an owner `withdrawUSDC`. This happened on Dec 22 to invoices `0xe430cb44...`, `0x4cf9b003...`, `0x7dca5359...` and `0x60f7857e...` (see `docs/evidence.md`). Two more paid attempts (`0x78d02589...`, `0x67a994bd...`) were served during e2e script debugging. The router holds 5.5 USDC collected from all paid attempts at the time of writing (after the 2026-12-24 hosted demo button run); the owner can withdraw it.

Another consequence of the surge: the two OpenFaucet proof-of-work claims used to top up the float (0.018 ETH to the deployer and 0.02 ETH to the demo agent; 0.038 ETH total) were needed because the higher gas option raised the LayerZero fee about 7x above the 100M setting (0.00093 -> 0.00647 ETH).

## Earlier measured runs

These are recorded with transaction links in `docs/evidence.md`:

- Day-2 gate (`npm run gate:pay`): Arbitrum gas fee 0.00000679 ETH, latency 31 s and 27 s (Arb tx to `is_paid` true); seller +0.25 USDC.
- Step-3 CLI (`passport-fetch`): end-to-end 49 s.
- Dashboard demo run (`POST /api/demo/run`): 34 s.
- Hosted demo runs on `https://web-production-809eb8a8.up.railway.app` (now `https://passport402.up.railway.app`): end-to-end 47-48 s; Stellar fee observed at 21,870,000 stroops (2.19 XLM), 51,970,000 stroops (5.20 XLM) and 75,198,570 stroops (7.52 XLM, manual retry) earlier during the Stellar fee surge.

## Balances at the time of writing (2026-12-24, after the hosted demo run on passport402.up.railway.app and refill)

- Router ETH float: 0.088052 ETH (floor 0.005, target 0.01). Covers about 12 demo runs at 0.00647384 ETH each before the floor. After the 2026-12-24 hosted demo run on passport402.up.railway.app (float 0.094526 -> 0.088052 ETH) no float top-up was needed; after the earlier 2026-12-24 hosted demo button run (float 0.1010001 -> 0.094526 ETH) no float top-up was needed either. After the final hosted smoke test (`npm run e2e` on 2026-12-23 20:40 UTC, float 0.101 -> 0.094526 ETH) two `fundGas()` calls from the demo agent restored it to 0.1010001 ETH. The second 2026-12-23 top-up used an OpenFaucet claim of 0.042 ETH to the demo agent and one `fundGas()` call of 0.036 ETH from the demo agent (float 0.065 -> 0.101 ETH). The first 2026-12-23 top-up used an OpenFaucet claim of 0.05 ETH to the demo agent and two `fundGas()` calls (0.047 ETH from the demo agent, 0.008 ETH from the deployer); transactions are in `docs/evidence.md`. Before it, the accidental hosted run and `npm run fund` left the float at 0.01 ETH (the clean-clone e2e run on 2026-12-22 took it from 0.017642 to 0.011168 ETH).
- Settlement vault: 10 USDC (floor 5, target 10). `npm run fund` moved 2.25 USDC into the vault earlier on 2026-12-22 (Stellar tx `02abca7946c4533c6a8b8d56fb9cc07f398339f17f1a6392c9ded97ffe6e7da7`, 7.75 -> 10 USDC) and another 0.25 USDC after the clean-clone e2e run (Stellar tx `b6df8ec83203d1c4c59c62271330bd5138e12138b181d48f980396ff22871f52`, 9.75 -> 10 USDC), 0.25 USDC after the final hosted smoke test (Stellar tx `8fb47963f833e2ea5409d5112685a23a317b142275ce7d5e89f41f69b04b81fe`, 9.75 -> 10 USDC), 0.25 USDC after the 2026-12-24 hosted demo button run (Stellar tx `1092dcb2ca51ac9aff725adb7124bc3b19b91020df6f581ce2c1cc19b1f7eac9`, 9.75 -> 10 USDC), and 0.25 USDC after the 2026-12-24 run on passport402.up.railway.app (Stellar tx `302576bf195805d0e042a38230401889092d3feb6555f2607678b17c375ce244`, 9.75 -> 10 USDC).
- Seller: 2142.5498777 USDC and 8834.2116957 XLM on Stellar testnet.
- Demo agent: 14.25 USDC and 0.003556 ETH on Arbitrum Sepolia.
- Deployer: 0.000655 ETH on Arbitrum Sepolia.
- Router `usdcCollected`: 5.75 USDC.
- `npm run doctor`: remote 8 checks, 8 ok, 0 warn, 0 fail on https://passport402.up.railway.app (2026-12-24, after the top-up); local 11 checks, 11 ok, 0 warn, 0 fail (2026-12-22).
