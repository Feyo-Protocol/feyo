# Freighter Wallet Integration

`FreighterAdapter` is an isolated, strongly-typed adapter for connecting to the
Freighter browser extension exclusively on **Stellar Testnet**.

## Security and Scope Boundaries

- **Public address access**: Queries the active Stellar public address (`G...`).
- **Explicit signing only**: After review and a separate user action, asks Freighter to sign one exact Testnet envelope. Never requests, touches or stores secret keys (`S...`). No auto-payment or submission.
- **Strict network requirement**: Explicitly enforces Stellar Testnet (`Test SDF Network ; September 2015`). Any connection attempt on Mainnet (`Public Global Stellar Network ; September 2015`) or unverified networks fails safely with an `unsupported_network` error.
- **Honest disconnect semantics**: Calling `disconnect()` resets in-memory application state to `idle`. It explicitly notes that local session state was reset without falsely claiming browser extension permissions were revoked.

## Connection States

`connect()` requests Freighter access and validates the public address and Testnet
passphrase. While connected, `refresh()` re-reads only the authorized address and
network; the workspace calls it every two seconds to notice account or network
changes. Polling requests no signing permission. If the account changes, balances for
the previous address are discarded and fetched again. If the network changes,
the session moves to an `unsupported_network` error state.

```
           ┌──────────────────────┐
           │        idle          │
           └──────────┬───────────┘
                      │ connect()
                      ▼
           ┌──────────────────────┐
           │      connecting      │
           └──────┬────────┬──────┘
  success         │        │ failure (missing, rejected, wrong network)
  ┌───────────────┘        └────────────────┐
  ▼                                         ▼
┌──────────────────────┐         ┌──────────────────────┐
│      connected       │         │        error         │
│ (G... address only)  │         │  (typed error code)  │
└──────────┬───────────┘         └──────────┬───────────┘
           │ disconnect()                   │ retry / connect()
           ▼                                ▼
┌──────────────────────┐         ┌──────────────────────┐
│        idle          │         │      connecting      │
└──────────────────────┘         └──────────────────────┘
```

## Manual Setup and Testnet Smoke-Test Steps

1. **Install Freighter Extension**:
   - Install Freighter from [freighter.app](https://www.freighter.app/) in Chrome, Firefox, or Brave.
   - Follow Freighter onboarding to create or import a test account. Keep your recovery phrase safe.

2. **Configure Network to Stellar Testnet**:
   - Open Freighter extension settings (gear icon) -> **Network**.
   - Select **Test Net** (Network Passphrase: `Test SDF Network ; September 2015`, Horizon: `https://horizon-testnet.stellar.org`).

3. **Fund Testnet Account**:
   - Copy your public address (`G...`).
   - Fund your test account via Stellar Friendbot at [laboratory.stellar.org/#account-creator](https://laboratory.stellar.org/#account-creator?network=test) or [stellar.org/developers](https://developers.stellar.org).
   - Verify that testnet lumens (XLM) appear in Freighter. Testnet tokens have zero monetary value.

4. **Verify Application Connection (/app)**:
   - Run Feyo locally (`npm run dev`) and visit `http://localhost:3000/app`.
   - Click **Connect Freighter**.
   - Approve the connection prompt in Freighter.
   - Verify that your public address is displayed with the **Stellar Testnet** badge.
   - Confirm that `/app` loads actual XLM and issued-asset balances from Testnet Horizon, including each issued asset's issuer.
   - Change the active Freighter account and confirm the previous account's balances disappear while the new public account loads.
   - Change Freighter to Mainnet while connected and confirm the workspace reports a wrong-network state and hides balances.
   - Use the local draft form with a valid Testnet recipient and exact decimal amount. Confirm the status remains **Draft** and says the payment has not been submitted.
   - Try an invalid recipient, zero amount, and an amount with more than seven fractional digits. Confirm actionable field errors appear.

5. **Verify Error States**:
   - **Wrong Network**: Switch Freighter network to **Public / Mainnet** and try connecting. Verify that an `Unsupported Network` warning is displayed explaining that Testnet is required.
   - **User Rejection**: Disconnect, initiate connection, and reject or dismiss the Freighter popup. Verify that a `Connection Rejected` notice appears with a **Try Again** button.
   - **Missing Extension**: Open in an incognito window without Freighter enabled. Verify that a `Freighter Not Found` warning appears with an install link.

6. **Verify Disconnection**:
   - Click **Disconnect**.
   - Confirm that the UI resets to the disconnected state and displays an honest notice that local session state was reset.
   - Confirm that balances are cleared. No payment can be signed without reconnecting, rebuilding a preview and approving it in Freighter. Broadcasting remains unavailable.

## Reviewed payment signing

`signReviewedPayment()` requires an in-process `ReviewedUnsignedTestnetPayment` and an explicit `approved: true` option from the **Sign in Freighter** click handler. It re-decodes the XDR, checks expiration, reads the active wallet address and exact Testnet passphrase, then compares the fresh Horizon source sequence with the sequence used for the preview. The passphrase and source address are passed explicitly to `signTransaction()`.

After the wallet responds, the adapter checks the wallet context again and validates that the returned envelope has the same transaction body and a source signature. Rejection, missing extension, changed account/network/sequence, expiry, cancellation or malformed signed XDR fail closed. The workspace discards successful signed XDR immediately and shows `Signed · Not submitted`; there is no submission or explorer link.
