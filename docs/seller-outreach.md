# Independent seller outreach

Draft message and onboarding checklist for independent API sellers who could try a paid endpoint on Passport 402 testnet.

## Current status for the hackathon submission

- **Planned, not achieved.** Outreach to independent API sellers is planned. No independent seller has joined. No unrelated buyer has paid an independent seller through Passport 402.
- **Accensa is a seller example only.** The Accensa example seller runs in a separate Railway project in the same Railway workspace as the hosted demo, and its paid test calls used project-controlled payers. Treat it as an external-org seller example, not an independent merchant, an unrelated customer or real revenue.
- **We do not claim market traction.** Do not claim three or more unrelated sellers, independent paying users or real revenue. This submission is testnet only with test USDC and no real funds.
- **Target if the plan works:** three or more unrelated API sellers, each with a paid testnet call from an unrelated buyer. A seller counts only after the onboarding checklist below is complete and the paid call is verified on chain.

The message below is a draft. Sending it or getting a reply does not count as a seller joining.

## Short outreach message

**Subject:** Testnet paid API pilot for [API name]

Hi [name],

We are building Passport 402, a way for AI agents to pay for Stellar API calls with USDC. It is testnet only, with test USDC and no real funds.

We are inviting a small group of API owners to try one paid endpoint on testnet. A paid call costs 0.25 test USDC. You add one endpoint with our small middleware, use a separate testnet seller account, and keep control of your API and keys. We help with setup, and there is no fee or commitment.

The pilot is not audited and not ready for mainnet. We want to learn whether paid API calls work for your use case and what needs to be better.

If this fits your API, reply with the endpoint you have in mind and a time for a short call. The seller guide is here: https://github.com/waypoint-works/passport402/blob/main/docs/seller-guide.md

Thanks,
[Name]
Passport 402

## Onboarding checklist

### 1. Qualify the seller

- [ ] The seller is unrelated to the Passport 402 team and Railway workspace, and controls their own API.
- [ ] The API has a public HTTPS endpoint that returns useful data for a per-call price.
- [ ] The seller accepts a testnet-only pilot: test USDC, no real funds, no audit and no mainnet promise.
- [ ] The seller agrees to share public transaction IDs and receipt links for evidence.
- [ ] Record the seller as "invited", not "joined".

### 2. Set up the paid endpoint

- [ ] Create a dedicated Stellar testnet seller account with a test USDC trustline. Keep its secret out of the repo, chat and logs. The server needs only the public `G...` address.
- [ ] Wrap one route with `withPassport`, or run `scripts/example-seller.ts`. Set the price (default 0.25 test USDC), resource path and public URL.
- [ ] Deploy on public HTTPS with a persistent disk for the SQLite file, or use another persistent invoice store.
- [ ] Keep owner keys, the demo agent key and `STELLAR_RETRY_SECRET` off the seller server.
- [ ] Check that `GET /api/health` returns `200`.
- [ ] Check that the paid endpoint returns `402` with both `passport` and `exact` options, and that the seller address, asset and amount are correct.

### 3. Run smoke tests

- [ ] Make one `exact` paid call from a funded Stellar testnet buyer account. Check HTTP `200`, `PAYMENT-RESPONSE.success: true`, a Stellar transaction ID and a seller balance increase of 0.25 USDC.
- [ ] If offered, make one `passport` paid call from a funded Arbitrum Sepolia buyer. Check HTTP `200`, receipt `served`, the LayerZero link and the Stellar transaction.
- [ ] Mark these calls as **smoke tests only**. Calls paid by the project team or project-controlled accounts are not independent market evidence.

### 4. Verify an independent paid call

- [ ] An unrelated buyer, with a wallet not controlled by Passport 402, pays the seller endpoint.
- [ ] Confirm HTTP `200` and the paid response body.
- [ ] Verify the `exact` Stellar transaction on Stellar Expert. For `passport`, check the receipt page and `/verify`.
- [ ] Confirm the seller received the test USDC in their own account.
- [ ] Confirm the seller agrees to be named in the docs.
- [ ] Record the date, seller, endpoint, price, invoice or transaction IDs, explorer links and how buyer independence was checked.
- [ ] Update the docs only with verified facts. Until then, keep the status as "invited" or "in setup".

### 5. Follow up and close the loop

- [ ] Ask the seller about setup time, call latency, price and whether they would keep the endpoint.
- [ ] Ask for one or two changes that would make the paid API useful.
- [ ] Offer removal at any time: remove the endpoint, revoke keys and delete stored invoice data.
- [ ] Do not promise mainnet support, real revenue or an audit date.

## Tracker template

Current independent sellers as of 2026-12-29: **0 joined**. Accensa is listed as a seller example only and does not count.

| Seller | API endpoint | Status | Independent paid calls | Verified tx | Notes |
|---|---|---|---|---|---|
| Accensa (example only) | `https://seller-production-6b4305b9.up.railway.app/api/paid/fee-stats` | Seller example | 0 (project-controlled payers only) | — | Same Railway workspace as the demo; not an independent seller |
