# Evidence

Real testnet proofs only. Never add hashes or links that were not observed.
Deploy scripts append one line per deployment. Fill flow evidence after each
`npm run e2e` run (date, flow, Arbitrum tx, LayerZero GUID/scan link, Stellar
tx, latency, fees).
- 2026-12-22 - deploy PassportRouter on Arbitrum Sepolia: `0xe2c21c28542aef3709c57f18d4286b492a42b0ad` - tx https://sepolia.arbiscan.io/tx/0xe9ffc501040ec7429b00559fb3853d0055bee615a9e20ad2e18710f8e8dc9326
- 2026-12-22 - deploy PassportSettlement on Stellar testnet: `CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4` - https://stellar.expert/explorer/testnet/contract/CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4
- 2026-12-22 - day-2 gate: 0.25 USDC pay() on Arbitrum Sepolia settled to USDC at the seller on Stellar testnet. Invoice `0x3a61a3f675e78ad76a3e7b525de54ab1095eae7d1679a8247dc6635199e66df3`. Router `0xe2c21c28542aef3709c57f18d4286b492a42b0ad`. Settlement `CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4`. Seller `GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26`. Arb tx https://sepolia.arbiscan.io/tx/0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65 . LayerZero scan https://testnet.layerzeroscan.com/tx/0x54a107cdf7d868c1c3262488a6fd77d295ace333b5c47da74b9e0901be0a5e65 . Seller +0.25 USDC, is_paid true, latency 31 s, Arb gas fee 0.00000679 ETH.
