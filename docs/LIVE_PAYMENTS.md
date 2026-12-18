# Manual Testnet payment check

Use Node 22.23.3, run `npm ci`, then `npm run test:live:payments` from the root. Alternatively select **Manual Stellar Testnet payments** in Actions and run it manually once the workflow is on the default branch. Normal tests and pull requests never trigger this check.

Each run checks Horizon's passphrase before requesting one Friendbot funding. The temporary issuer funds the other accounts. Feyo then checks missing and wrong-issuer trustlines, low issued balance, a native and an issued payment, and finally a memo-required destination. Refusals stop before signing or posting. Only provisioning uses SDK transactions directly. The two actual payments use Feyo review, a temporary signer, memory-only attempt storage, submission, exact-hash verification and receipt creation.

A successful run prints four refusal checks and two verified public hashes. Exit 2 means infrastructure or settlement evidence was unavailable (including funding limits and timeouts). Check Testnet health and any reported hash before retrying. Exit 1 means a setup or Feyo assertion failed. Inspect the named stage without dumping envelopes, secrets or raw responses. A pending attempt is queried by its original hash only. Requests have a 25-second ceiling and the process stops within 185 seconds after compilation.

Never supply credentials. Keys disappear with the process. Test assets have no monetary value. This does not replace a real-wallet test or a security review.
