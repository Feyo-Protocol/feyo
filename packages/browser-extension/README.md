# Feyo Testnet Inspector (draft)

Chromium MV3 extension. Load `packages/browser-extension` as an unpacked
extension, then select a public address or transaction hash, or right-click a
Feyo request link and choose **Inspect with Feyo Testnet**. The extension does
not sign, request keys, submit payments or use Mainnet.

Permissions:

- `contextMenus`: add an explicit action for a selected string or link.
- `storage`: pass the selected value to the popup through session storage. It
  is removed after reading and expires with the browser session.
- `https://horizon-testnet.stellar.org/*`: read public Testnet account and
  transaction facts. No content scripts or page-wide read permissions are used.

Only selections chosen by the user are processed; secret-like selections are
refused before storage. Links are parsed offline and not fetched. Feyo links do
not authenticate an organizer or provide integrity protection: independently
confirm the full address and amount. Account existence is not a safety check.
The preview only accepts public G-addresses and supports the configured official
Feyo host, not third-party deployments or muxed destinations.

Unverified draft: extension packaging, actual Chromium behavior, keyboard
accessibility and the included scenarios require maintainer review. No extension
store publication or live-network evidence is claimed.
