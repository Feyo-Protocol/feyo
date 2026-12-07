# Issue #58: real-wallet issued-asset Testnet smoke check

Run this only after the PR passes CI and a reviewer has checked its payment boundaries. Use disposable Stellar Testnet accounts and a test-issued token. Never send a recovery phrase, secret key or signed XDR to a maintainer or issue.

## Prepare accounts

1. Pick one **Testnet** token by its exact `asset_code` and issuer public `G...` address. A code such as `USDC` is not sufficient to identify official USDC. A disposable token issued for this test is acceptable, but describe it as a test token.
2. Prepare three distinct public accounts: issuer, sender and receiver. The sender and receiver must each have a trustline for the exact token. The issuer must send a small test balance to the sender outside Feyo first. Both ordinary accounts need test XLM for their reserves; the sender needs XLM for the network fee.
3. In Freighter, select **Testnet** and connect the sender in Feyo. Confirm the token appears in the Feyo portfolio with the expected full issuer address. Check that the receiver has enough trustline capacity.

For a disposable token, the official Stellar Lab can build a separate `Change Trust` transaction for each non-issuer account, followed by an issued-asset payment from the issuer to the sender. Each transaction should contain only its intended operation. If Lab disables **Sign transaction**, scroll below the operations to read its validation error; remove any extra blank operation. Sign through the wallet after reviewing the Testnet account, exact asset code and full issuer. Never enter a recovery phrase or private key into a website. Feyo itself does not issue assets or create trustlines.

If the PR's Vercel preview requires a sign-in you do not have, run the checked-out PR branch locally with `npm ci` and `npm run dev`, then use its local `/app` route. Record the branch and commit used; do not treat an unmerged PR as the deployed production app.

## Send and verify

1. Create a draft to the receiver for a small amount. Build the unsigned preview. Independently compare the displayed source, receiver, amount, **asset code and full issuer**, maximum XLM fee bid and expiry with your intention.
2. Confirm review, approve signing in Freighter, and confirm Feyo says `Signed · Not submitted`. Reload and reconnect the same account; the saved attempt must still show the exact asset and issuer.
3. Select **Submit signed payment** once. If the result is uncertain, select **Check exact hash**. Do not make a new payment while the saved attempt is unresolved. Only retry the identical signed envelope while it remains valid.
4. Open the public transaction on Testnet Horizon. Confirm `successful: true` and a successful payment operation with the exact sender, receiver, seven-decimal amount, `asset_code` and `asset_issuer`. Compare the hash, ledger and operation with Feyo's `Verified · Testnet` result and receipt.

## Negative checks

- A receiver missing the exact trustline, a trustline with the same code but another issuer, or an unauthorized/full trustline must prevent preview or submission.
- A wallet account/network change, rejected signing prompt, memo-required receiver, expired envelope, unavailable Horizon or ambiguous response must not be shown as `Verified` without exact ledger evidence.
- Confirm an existing saved native-XLM attempt still loads after deployment; do not clear one merely to test compatibility.

Record the branch/commit, date, wallet/browser versions, asset code and public issuer, public sender/receiver (only with consent to their linkability), exact amount, hash, ledger, operation ID, observed UI status and any mismatch. Keep screenshots free of unrelated wallet data. Update the handoff with real evidence before claiming a Feyo-issued-asset transfer works in production.
