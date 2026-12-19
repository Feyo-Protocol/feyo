# Independent QR compatibility fixtures

`decoded.json` records 28 generated matrices that were compared module-for-module with **node-qrcode 1.5.4** in byte mode, error correction L, mask 0, then rasterized with a four-module quiet zone and decoded by **jsQR 1.4.0**. Both reference tools are MIT licensed. Payloads include native/issued requests, a receipt, UTF-8, boundary lengths and all versions 1–20. No wallet data, frames or network service is involved.

The normal suite checks that current encoder output exactly matches those independently decoded matrices. This catches the corrected level-L parity-table shift affecting versions 12–18 without adding a runtime or test dependency to the application.

To reproduce the independent encode/decode step, compile with `npm test`, then install the two pinned reference tools in a temporary directory outside the checkout:

```sh
npm install --prefix /tmp/feyo-qr-tools --ignore-scripts --no-audit --no-fund jsqr@1.4.0 qrcode@1.5.4
NODE_PATH=/tmp/feyo-qr-tools/node_modules node scripts/generate-qr-fixtures.mjs
```

The optional generator refuses a reference-matrix difference or any decode that does not reproduce the exact input. It deterministically rewrites the JSON only after all checks pass. Do not replace expected fixtures merely to accept changed encoder output; inspect a compatibility failure first. A real-phone scan remains a separately deferred manual check.
