# Portable signed receipts

Passport 402 serves a JSON receipt for every invoice at
`GET /api/passport/receipt/<invoiceId>`. The schema is stable for testnet use:

- `schemaVersion`: `"passport402.receipt.v1"`
- `invoiceId`, `path`, `status`, `amount6`, `amount7`, `seller`, `resource`
- `baseTx`, `lzGuid`, `stellarTx` (nullable)
- `createdAt`, `paidAt`, `servedAt`
- `links`: `base`, `lzScan`, `stellar`
- `payload`: served payload or `null`
- `signature`: `null` or `{ algorithm, keyId, publicKey, value }`

## Signature

The server signs the canonical JSON of the receipt without `signature` (and with
`schemaVersion` included) using Ed25519.

- Canonical JSON sorts object keys at every level, keeps array order and uses
  compact JSON.
- `publicKey` is the raw 32-byte Ed25519 public key as base64url.
- `keyId` is `ed25519:` plus the first 16 hex characters of SHA-256 of
  `publicKey`.
- `value` is the raw 64-byte Ed25519 signature as base64url.
- Signing key env var: `RECEIPT_SIGNING_KEY` on the `web` service. It is a
  base64url 32-byte seed or a PKCS8 PEM private key. Never commit or print it.
- Published key endpoint: `GET /api/passport/receipt-key` returns
  `{ schemaVersion, algorithm, keyId, publicKey }`; it never returns the secret.
  Receipts before a key is configured have `signature: null`.

Generate a new testnet signing seed (save it only in Railway variables, never in
git or logs):

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

## Verify offline

`verifyReceiptSignature` is exported from `@passport402/sdk/receipt`. The CLI
checks the receipt JSON and exits `1` on any mismatch:

```bash
npm run receipt:verify -- receipt.json
# Pin the published key from GET /api/passport/receipt-key:
npm run receipt:verify -- receipt.json --public-key <base64url> --key-id ed25519:<hex16>
```

A valid signature proves the receipt data was signed by the matching key. Check
the keyId against the published endpoint and check the transaction links before
you trust a receipt.
