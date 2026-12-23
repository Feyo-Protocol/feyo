# Checkout button integrations

This page shows the same Testnet checkout settings with the framework-free web
component and the optional React wrapper. Both open the reusable Feyo request
in a new tab, then watch public incoming Testnet records for a possible exact
amount/asset match. Neither component verifies an order or makes a payment.

Load the package stylesheet as a separate same-origin stylesheet (or provide
an equivalent external stylesheet). No inline script or style block is needed.
For example, a strict policy can allow `script-src 'self'; style-src 'self'`
and the Testnet Horizon origin in `connect-src`.

## Framework-free custom element

In the application’s external JavaScript entry point:

```ts
import {
  registerCheckoutPayButtonElement,
  type CheckoutPayButtonElement,
} from "@feyo/testnet-checkout-kit";
import "@feyo/testnet-checkout-kit/styles.css";

registerCheckoutPayButtonElement();
const button = document.querySelector("feyo-pay-button") as CheckoutPayButtonElement;
button.configure({
  pageUrl: "https://shop.example/checkout/order-42",
  destination: "G...public Testnet destination...",
  amount: "12.50",
  asset: "XLM",
  color: "blue",
  text: {
    openRequest: "Review Testnet request",
    waiting: "Waiting for a possible match…",
    possibleMatch: "Possible match — verify on your server before fulfillment.",
  },
  onPossibleMatch(payment) {
    // Send the hash to your own server's independent exact-payment verifier.
    // Do not fulfill an order based on this browser callback alone.
    void payment;
  },
});
```

## React wrapper

Import React support only in applications that already use React. React is an
optional peer dependency; the package’s framework-free entry point does not
load it.

```tsx
import { CheckoutPayButton } from "@feyo/testnet-checkout-kit/react";
import "@feyo/testnet-checkout-kit/styles.css";

export function OrderPayment() {
  return (
    <CheckoutPayButton
      pageUrl="https://shop.example/checkout/order-42"
      destination="G...public Testnet destination..."
      amount="12.50"
      asset="XLM"
      color="purple"
      text={{ openRequest: "Review Testnet request" }}
      onPossibleMatch={(payment) => {
        // Send the hash to your server's exact-payment verifier; do not fulfill here.
        void payment;
      }}
    />
  );
}
```

## Styling and status semantics

The built-in CSS offers `blue`, `green`, `purple`, and `neutral` presets. To
choose another brand color under a strict CSP, set the `--feyo-pay-button-color`
custom property from your own external stylesheet, for example
`feyo-pay-button[data-color] { --feyo-pay-button-color: #174ea6; }` in a stylesheet loaded after the package CSS. Labels use text nodes,
not HTML. The request link is a native keyboard-focusable anchor and status
changes use a polite live region; configuration failures are announced as
alerts. Removing the element stops its watcher.

`possible_match_found` means Horizon returned an incoming payment with the
configured exact amount and asset at the destination. Request links have no
unique order identifier, so this can be an unrelated payment. Verify the exact
transaction hash, source, destination, amount, asset and issuer on your server
before fulfilling an order.
