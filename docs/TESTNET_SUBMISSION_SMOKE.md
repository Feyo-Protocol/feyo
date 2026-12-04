# Issue #49: real-wallet Testnet smoke check

This checklist is for a maintainer after code review and CI. Use dedicated Stellar **Testnet** accounts and test XLM only. Record public hashes and ledger evidence in the PR; never share a recovery phrase, private key or signed XDR.

1. In Freighter/Varial, select **Testnet** and confirm the passphrase `Test SDF Network ; September 2015`. Fund both source and destination with Friendbot test XLM. Use a small native-XLM amount that leaves source reserve and fees intact.
2. Create a draft for the funded destination. Build the unsigned preview and read back the full source, destination, exact amount, fee, sequence and expiry. Confirm review.
3. Approve **Sign in Freighter**. Before pressing Submit, confirm the workspace says `Signed · Not submitted`, shows the exact intended details, and Horizon has no transaction at the saved hash. Reload, reconnect the same account and verify the saved attempt reappears without the session draft.
4. Press **Submit signed payment** once. If the UI reports uncertainty, press **Check exact hash** before any retry. An explicit retry must use the identical saved XDR/hash and only while the time bound remains valid.
5. Open the resulting Testnet transaction in an independent explorer or Horizon. Confirm the transaction succeeded and its payment operation has the exact source, destination, native XLM asset and stroop amount. Compare the hash and ledger with Feyo's `Verified · Testnet` display. Compare the actual `fee_charged` to the preview's **maximum network fee bid**; they can differ. A submission HTTP response alone is insufficient evidence.
6. Reload, reconnect, recheck the same hash, then clear the resolved local attempt. Confirm a fresh draft can now be prepared. Separately check that declining a wallet prompt and changing account/network before submission do not broadcast.

If the transaction expires, Feyo must leave it unresolved until the original hash is still 404 after Horizon shows a ledger closed past the envelope's maxTime. If Horizon is unavailable or a lookup is malformed, preserve the attempt and do not create a new payment for that account.

Record: date, branch/commit, wallet extension version, browser, source and destination public addresses (if you consent to publishing their linkability), exact amount, transaction hash, ledger, operation ID, and any mismatch. Keep screenshots free of unrelated wallet data. Only then update the handoff, roadmap and deployment claims.
