# Browser wallets on Stellar Testnet

The workspace selects a WalletAdapter and creates a fresh session when the selection changes. Connect requests public access. Disconnect clears local state and leaves browser permissions under the user's control. Persisted attempts keep their existing account-scoped recovery path.

Freighter loads its SDK on demand. The experimental Scopuly bridge reads [the injected provider](https://extension.scopuly.com/docs/provider-api/) only on use. It adds zero third-party package bytes and redistributes no extension code. The MIT-licensed Stellar Wallets Kit 2.8.0 integration provided a compatibility reference. The extension is maintained separately, and its license, continued availability and real Testnet behavior still need confirmation.

Both adapters require the active public address, Testnet label and exact Testnet passphrase. An absent or inconsistent response blocks the operation. The shared signing path rechecks account, network, source sequence, reviewed transaction and exactly one valid signature. Neither adapter submits payments or supports multisig. Only a separate user action can submit a saved signed attempt.

## Manual check before release

1. In an isolated browser profile, select Testnet in Scopuly. If unavailable, record the extension version and stop.
2. Choose Scopuly in /app and connect. Compare the account with the extension. Review a small Testnet payment and decline signing. Check that nothing was submitted.
3. Review again and approve signing. Confirm the signed state precedes any submission. Switch wallets and confirm the draft, preview and verification evidence clear.
4. Record the browser, extension version and result. Never include secrets or signed envelopes.

Mocked provider and browser tests cover the contract. A real extension check is pending.
