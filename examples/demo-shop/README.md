# Demo shop (order logic)

Shows the part developers most often get wrong: **the server, not the browser, decides whether an order is paid.** Stellar Testnet, no real value.

`orders.ts` holds the order logic with plain in-memory state. The browser can only send a transaction hash and a source address; the server checks them with the Feyo verifier (`packages/verifier`) against the Testnet ledger, using the amount and destination the **server** chose.

- Order states: `waiting`, `checking`, `paid`, `expired`, `problem`.
- Request links have no order number, so each order gets a slightly different amount (the price plus a few stroops, 0.0000001 each). One transaction can pay for only one order: a used hash is remembered and refused for any other order.
- A wrong amount, a wrong asset or a failed transaction never marks an order paid.
- "Not found" and "could not check" return the order to `waiting` so the buyer can retry; they never mean paid.

This folder has the order logic and its tests. The product pages, the HTTP server, the checkout request and a recorded real Testnet order are not included yet.
