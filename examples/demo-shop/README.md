# Feyo Testnet demo shop

This runnable example shows the part developers most often get wrong: **the server, not the browser, decides whether an order is paid.** It uses Stellar Testnet only; test assets have no real value.

## Screenshots

These local screenshots show the product list and a waiting checkout created with a fixture recipient. No payment was submitted.

![Demo shop product list](./demo-shop-products.png)

![Waiting Testnet checkout](./demo-shop-checkout.png)

## Run locally

Requires Node.js 22.13 or newer. From the repository root:

```powershell
npm ci
$env:FEYO_SHOP_DESTINATION = "G...your public Testnet recipient address..."
npm run demo-shop:start
```

Or with a POSIX shell:

```sh
npm ci
FEYO_SHOP_DESTINATION="G...your public Testnet recipient address..." npm run demo-shop:start
```

Use only a public Stellar **Testnet** address. The shop binds to `127.0.0.1:3000` by default; `PORT`, `HOST`, and `FEYO_SHOP_URL` can be set for a local setup. No database, credentials, wallet keys, or recovery phrases are needed. Open <http://localhost:3000>, select a product, and continue through its checkout page.

The product prices are defined in `orders.ts`; values sent by the browser never set the price. Each order gets a unique exact XLM amount by adding one stroop per order, since Feyo request links do not include an order ID. The checkout creates its link with the existing `packages/checkout` helper. To pay, open the link, review it, and use your own Testnet wallet. The shop accepts only the transaction hash and public source address, then independently checks the exact payment using the fixed public Testnet Horizon verifier.

Never enter a secret key or recovery phrase into the shop. It does not sign, submit, or hold transactions. A submitted hash, signature, or browser message alone is never treated as payment.

## Order flow and states

`orders.ts` owns the in-memory order rules. `server.ts` exposes product, checkout and order pages, plus endpoints to create an order, submit a hash and read server-side order state. The browser can send only a product ID when creating an order; the server chooses its price. It can submit a transaction hash and source address for checking, but cannot set the order state.

- Order states: `waiting`, `checking`, `paid`, `expired`, `problem`.
- Request links have no order number, so each order gets a slightly different amount (the price plus a few stroops, 0.0000001 each). One transaction can pay for only one order: a used hash is remembered and refused for any other order.
- A wrong amount, a wrong asset or a failed transaction never marks an order paid.
- "Not found" and "could not check" return the order to `waiting` so the buyer can retry; they never mean paid.
- Order state is held in memory by the server, so reloading the order page keeps its state while the server is running. Restarting the process clears this demo data.

## Build and tests

```sh
npm run demo-shop:build
npm test
```

The server tests exercise the HTTP routes with deterministic Horizon fixtures, including a reused hash, wrong amounts/assets, request-size limits, server-owned prices and reloading order state. They make no live network calls.

A genuine Testnet checkout is a separate manual smoke test. On 2026-12-21 the maintainer accepted the implementation with that live-wallet check explicitly deferred. No matching public Testnet order/hash has been provided or claimed; fixtures and server responses do not substitute for live ledger evidence.

## Not included

No products for sale, database, accounts, hosting, production checkout, real-value payments or Mainnet.
