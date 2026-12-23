# @feyo/testnet-checkout-kit

Framework-free helpers for creating a reusable Feyo Testnet request link and watching public incoming payment records for **possible matches**. This kit is read-only: it never accepts keys, holds keys, signs transactions, or submits payments.

## Build and install

```sh
npm run checkout:build
npm pack ./packages/checkout
```

The package requires Node.js 22.13+ for tooling and `@stellar/stellar-sdk` as a peer dependency. The React adapter is a separate optional peer dependency (`react >=18`). Install the SDK in a website project, then import the framework-free API from `@feyo/testnet-checkout-kit`.

## Create a request link

```ts
import { createCheckoutLink } from "@feyo/testnet-checkout-kit";

const result = createCheckoutLink(
  "https://shop.example/checkout/order-42",
  "G...recipient public key...",
  "12.50",
  "XLM",
);
if (!result.ok) throw new Error(result.message);
console.log(result.url); // Reusable Testnet payment request URL
```

The asset may also be `{ code: "USDTEST", issuer: "G...issuer public key..." }`.
The link format is Feyo's existing request format and carries no unique order
reference. Do not treat it as an invoice, identity proof, or payment receipt.

## Watch for possible matches

```ts
import { watchForPossiblePayments } from "@feyo/testnet-checkout-kit";

const watch = watchForPossiblePayments(result.request, {
  since: new Date(),
  onStatus(status) {
    // waiting | possible_match_found | expired
    console.log(status);
  },
  onPossibleMatch(payment) {
    // Each distinct payment operation is reported, including equal payments.
    console.log("Possible match; verify the transaction before fulfilling:", payment);
  },
  onError(message) { console.warn(message); },
});

// Stop on navigation, cancellation, or when your own view is disposed.
watch.stop();
await watch.done; // "stopped" or "expired"
```

Watching reads public Stellar Testnet Horizon payments only. The default watch
lasts five minutes; `maxDurationMs` is bounded to 1 second–15 minutes and the
poll interval to 1–30 seconds. HTTP 429 responses trigger exponential backoff
(up to one minute). The watcher also stops on `pagehide` when leaving or unloading the page. Switching to another tab alone does not stop it. An independent timer enforces the limit even if a provider or response body stalls.

A **possible match** means only that a successful incoming classic payment to
the requested G/M destination, after the selected start time, had the exact
amount and asset identity (including issuer). Request links have no unique
reference, so an unrelated payment can match and a match does **not** prove an
order was paid. Verify the exact transaction hash and operation on the public
ledger before fulfilling an order. This client package is not a server-side
payment processor. Each scan reads at most five pages of 200 records; reaching that cap reports an error and matching history may be incomplete. Transient failures do not mean that no payment occurred.

## Ready-made pay button

The package also includes an accessible `<feyo-pay-button>` custom element. It
renders the exact amount and destination, opens the reusable request in a new
tab, then shows the existing read-only watch states. Configuration errors are
announced instead of producing a broken link; removing the element stops its
watch. It never signs, submits, or calls a possible match a verified payment.

```ts
import { registerCheckoutPayButtonElement, type CheckoutPayButtonElement } from "@feyo/testnet-checkout-kit";
import "@feyo/testnet-checkout-kit/styles.css";

registerCheckoutPayButtonElement();
(document.querySelector("feyo-pay-button") as CheckoutPayButtonElement).configure({
  pageUrl: "https://shop.example/checkout/order-42",
  destination: "G...recipient public key...",
  amount: "12.50",
  color: "blue",
  text: { openRequest: "Review payment request" },
});
```

The optional, typed React adapter is a separate entry point and peer dependency:

```tsx
import { CheckoutPayButton } from "@feyo/testnet-checkout-kit/react";
import "@feyo/testnet-checkout-kit/styles.css";

<CheckoutPayButton pageUrl="https://shop.example/checkout/order-42"
  destination="G...recipient public key..." amount="12.50" color="purple" />
```

Both examples use externally loaded JavaScript and CSS and work with a strict CSP;
no inline script is required. See the full [checkout integration example](./examples/checkout-integrations.md)
for text settings, callbacks, CSS customization, accessibility, and server-side
verification boundaries.

## Optional status custom element

```ts
import { registerCheckoutStatusElement } from "@feyo/testnet-checkout-kit";

registerCheckoutStatusElement();
const status = document.querySelector("feyo-checkout-status");
status.configure({ request: result.request, requestUrl: result.url });
status.setStatus("waiting"); // or "possible_match_found" / "expired"
```

The element shows the amount, asset, destination, Feyo request link, current
status and the limits of a possible match. It has no wallet or signing code.

## Full reference

The framework-free exports are described at `/docs/reference/checkout`; the optional React wrapper has its own `/docs/reference/checkout-react` page. Both references are generated from the package types and comments.
