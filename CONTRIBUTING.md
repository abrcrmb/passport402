# Contributing to Passport 402

Thank you for your interest. This project is a testnet-only MVP. All work stays
on Arbitrum Sepolia and Stellar testnet with test USDC. Do not add mainnet
support, real funds or production keys.

## Rules

- Never commit secrets, `.env` files, private keys or seed phrases. Use
  `.env.example` for names only.
- Do not print secrets or tokens in logs, tests or issue reports.
- Keep every payment path fail closed. A payment is served only after Stellar
  confirms it, or after the x402 facilitator confirms settlement for `exact`.
- Update `docs/evidence.md` when you add real testnet proof. Do not present mock
  or local data as live testnet proof.
- Do not claim an audit, an independent seller or real revenue that does not
  exist.
- Follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

Requirements: Node.js 22.12 or later. Foundry is needed for EVM contracts. Rust
and the Stellar CLI are needed for the Stellar contract.

```bash
git clone https://github.com/waypoint-works/passport402.git
cd passport402
npm ci
cp .env.example .env
```

Fill `.env` locally. Use testnet keys only. Never commit it.

## Checks

```bash
npm test              # Vitest unit tests
npm run typecheck     # SDK and web typecheck
npm run build         # Next.js production build
cd contracts-evm && forge test      # Solidity tests
cd contracts-stellar && cargo test  # Stellar contract tests
```

Run the checks that cover your change before you open a pull request.

## Pull requests

1. Open an issue first for large changes, so the design can be discussed.
2. Create a branch from `main`.
3. Make a small, focused change with tests.
4. Run the relevant checks.
5. Describe what changed, how you tested it, and what you could not test.
6. Keep the PR free of secrets and unrelated formatting changes.

## Security and conduct

Report security problems privately through the repository's **Security** tab as
described in [SECURITY.md](SECURITY.md). Do not open a public issue for a
vulnerability. For conduct problems, contact the maintainers through GitHub.
