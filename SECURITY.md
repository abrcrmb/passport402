# Security Policy

## Scope

Passport 402 is **testnet only**: Arbitrum Sepolia and Stellar testnet with test
USDC. It holds no real funds. The contracts, scripts and app have **not been
audited** and are not ready for mainnet.

The trust model, owner powers and known limits are in
[`docs/security.md`](docs/security.md).

## Reporting a vulnerability

Do not open a public issue for a security problem. Report it privately:

1. Open the repository on GitHub.
2. Click the **Security** tab.
3. Click **Report a vulnerability**.

This uses GitHub private vulnerability reporting.

Please include:

- What is affected (contract, script, app route or package).
- Steps to reproduce, or a small proof of concept.
- The impact you expect.
- Any limits or assumptions.

Never put real private keys, seed phrases, tokens or `.env` contents in a
report. If a test key is exposed, say so and do not paste the value.

## What to expect

This is a small testnet project maintained on a best-effort basis. We will
confirm the report, ask for details if needed, and tell you when a fix is
planned or released. We do not offer a bug bounty or a response-time guarantee.

## Supported versions

Only the current `main` branch receives fixes. Older deployments and drained
contracts are historical evidence and do not receive updates.
