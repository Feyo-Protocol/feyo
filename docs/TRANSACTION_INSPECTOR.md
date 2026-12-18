# Read-only Stellar transaction inspector (issue #90)

**Work in progress — not yet independently audited.**

At `/app/inspect`, paste Stellar transaction envelope XDR and choose Testnet or Mainnet **only to calculate the hash**. Unsigned envelope XDR does not encode its intended network. Feyo remains Testnet-only for all payment features.

The parser uses the installed Stellar SDK on the client, rejects empty, non-base64, malformed and oversized inputs (100,000-character maximum), and does not call Horizon, RPC, wallet APIs or application servers. XDR is held only in the current form while open: there is no persistence, logging, signing or submission.

A fee-bump envelope displays the external fee payer plus the inner transaction. Each classic operation has a plain-language description. `setOptions` signer/threshold changes and `accountMerge` raise CRITICAL notes. Sponsorship, issuer authorization, clawback, differing operation sources, missing finite expiry and undecoded Soroban operations raise WARNING notes.

**A lack of flags does not mean the transaction is safe.** This is not transaction simulation or contract-argument analysis. Never sign a contract invocation based solely on this inspector.

Remaining acceptance work: real XDR fixtures for every classic operation and fee-bump edge case, cross-SDK version tests, and passing CI/browser checks. Keep issue #90 open until verified.
