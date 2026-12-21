# @feyo/testnet-payment-verifier

Read-only check that **one exact classic payment** happened on **Stellar Testnet**. Give it a transaction hash and the payment you expected (source, destination, asset and amount). It reads that transaction and its operations from the public Testnet Horizon and tells you whether they match.

It never builds, signs or submits a transaction and never asks for a secret key. It is the same verifier the Feyo app uses (`src/lib/stellar/payment-verification.ts`), compiled from the same source.

> Status: development package. It is not published to npm and has no release version yet. Testnet only.

## Install

Requires Node 22.13 or newer and `@stellar/stellar-sdk` 17.3 or newer (a peer dependency, so your app and the verifier share one SDK).

From a Feyo checkout:

```bash
npm ci
npm run verifier:build
npm pack ./packages/verifier          # writes feyo-testnet-payment-verifier-0.0.0-development.tgz
```

In your project:

```bash
npm install @stellar/stellar-sdk@^17.3.0 /path/to/feyo-testnet-payment-verifier-0.0.0-development.tgz
```

## Example (Node)

Save as `verify.mjs` and run `node verify.mjs`. Replace the values with the payment you expect.

```js
import {
  createTestnetHorizonVerificationClient,
  isVerifiedTestnetPaymentEvidence,
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
} from "@feyo/testnet-payment-verifier";

// 1. Turn text input into a checked expectation. Nothing is fetched yet.
const prepared = prepareTestnetPaymentVerification({
  transactionHash: "abababababababababababababababababababababababababababababababab",
  source: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  destination: "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
  amount: "12.5",
  assetType: "native", // or "issued" with assetCode and issuer
  assetCode: "",
  issuer: "",
});
if (!prepared.ok) {
  console.error(prepared.issues.map((issue) => `${issue.field}: ${issue.message}`).join("\n"));
  process.exit(1);
}

// 2. Read Testnet Horizon with a time limit. The client is locked to the public Testnet Horizon URL.
const result = await verifyTestnetPaymentWithTimeout(prepared.expected, {
  client: createTestnetHorizonVerificationClient(),
  timeoutMs: 10_000,
});

// 3. Act on the result.
if (result.status === "verified" && isVerifiedTestnetPaymentEvidence(result.evidence)) {
  console.log(`verified: ledger ${result.evidence.ledger}, operation ${result.evidence.operationId}`);
} else {
  console.log(`${result.status}: ${result.message}`);
}
```

`createTestnetHorizonVerificationClient({ fetchImpl })` accepts your own `fetch`, which is how the package tests run without the network.

## API

| Export | Purpose |
| --- | --- |
| `prepareTestnetPaymentVerification(form)` | Validates text input (hash, G-addresses, decimal amount up to 7 places, asset) and returns `{ ok: true, expected }` or `{ ok: false, issues }`. |
| `verifyTestnetPaymentWithTimeout(expected, { client?, signal?, timeoutMs? })` | Runs the check with one time limit (default `DEFAULT_VERIFICATION_TIMEOUT_MS`, 10 seconds) and an optional `AbortSignal`. |
| `createTestnetHorizonVerificationClient({ fetchImpl? })` | Read-only Horizon client fixed to `https://horizon-testnet.stellar.org`. |
| `isVerifiedTestnetPaymentEvidence(value)` | `true` only for an evidence object created by this copy of the verifier in this process. |
| Types | `TestnetPaymentVerificationFormInput`, `ExpectedTestnetPayment`, `TestnetPaymentVerificationResult`, `VerifiedTestnetPaymentEvidence`, `TestnetPaymentAsset`, and related types. |

## Result types

Every result has a `status`:

| `status` | Meaning |
| --- | --- |
| `verified` | A successful Testnet transaction with this hash contains at least one payment operation matching source, destination, asset (code **and** issuer) and amount. `evidence` identifies the first matching operation by its operation ID, ledger and details; it does not establish that the match is unique. |
| `not_found` | Horizon has no transaction with this hash (it may not exist, or may not be ingested yet). Not a failure. |
| `failed` | The transaction exists but failed on the ledger. No payment happened. |
| `mismatched` | The transaction succeeded but no single payment operation matches. `mismatches` lists the fields (`source`, `destination`, `amount`, `asset`, `operation_type`). |
| `invalid_request` | The expected payment or options were invalid; no request was made. |
| `unavailable` | Horizon could not be reached, timed out, was cancelled or returned an error status. Try again; this says nothing about the payment. |
| `malformed` | Horizon answered with data that could not be read strictly. Nothing is assumed. |

## What a result proves, and what it does not

- `verified` proves that the public Testnet ledger, as reported by the Horizon instance queried, holds that exact payment operation. It does not prove who controls the accounts, that an invoice or order was paid, that an issued asset is valuable or official, or anything about Mainnet.
- Test assets have no monetary value.
- **Trusted evidence lives in memory.** Evidence is tracked with a `WeakSet` inside this module. `isVerifiedTestnetPaymentEvidence` returns `false` for evidence that was copied (spread, `structuredClone`), sent as JSON, stored and read back, or created by another installed copy of the package. To trust a payment again in another process or service, verify the hash again there.
- Use the result for display and your own records; do not treat a stored `status: "verified"` string as proof.

## Not included

No React, Next.js or wallet code, nothing that signs or sends, no Mainnet, no hosted API. The package contents are checked by `packages/verifier/test/package.test.mjs`.

## Development

```bash
npm run verifier:build   # compiles packages/verifier/index.ts and the shared src/lib modules it imports into packages/verifier/dist
npm run verifier:test    # builds, packs, installs the tarball in a temporary folder outside the repo, and runs it with a mocked fetch
```

## Full reference

Every export is described at `/docs/reference/verifier` on the Feyo website, generated from the types and comments in this package.
