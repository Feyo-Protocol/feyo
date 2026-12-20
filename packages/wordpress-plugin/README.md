# Feyo Testnet Request (WordPress plugin)

Puts a Feyo **Stellar Testnet** payment request on a WordPress page. Every request shows "Stellar Testnet, no real value." It only builds a link to the Feyo request page: it does not confirm payments and holds no wallet or key.

## Set up

1. Copy the `feyo-testnet-request` folder into `wp-content/plugins/` and activate it.
2. Open **Settings → Feyo Testnet request** (administrators only) and enter the recipient public address. The address checksum is checked, not only its length. Leave the asset fields empty for XLM, or enter an asset code and the full issuer address.
3. In the block editor, add **Feyo Testnet request** from the Widgets category. Enter the recipient public address, exact amount, asset code, optional issuer, and label in the block settings. The editor preview is rendered by the same PHP function as the shortcode.

The block keeps the amount as text. Use `XLM` with an empty issuer for native XLM; an issued asset requires its exact code and full issuer address. The rendered request always says **"Stellar Testnet, no real value."**

The shortcode remains supported and uses the site settings by default:

```text
[feyo_request amount="12.5" label="Coffee"]
```

It can also take the same explicit details as the block:

```text
[feyo_request recipient="G..." amount="12.5" asset="XLM" label="Coffee"]
[feyo_request recipient="G..." amount="2.5" asset="USD" issuer="G..." label="Invoice"]
```

Amounts are kept as text and must be a positive decimal with at most 7 places. The label is always shown as plain text.

## Links

Links use the same version 1 (XLM) and version 2 (issued asset) format as `src/lib/payments/request.ts`. `tests/examples.json` holds shared example links: the repository's TypeScript tests check them against Feyo's own builder, and `tests/test-links.php` checks the PHP builder against the same file:

```bash
php packages/wordpress-plugin/tests/test-links.php
```

The `WordPress plugin` GitHub Actions workflow runs those PHP checks and installs the plugin into a clean WordPress/MySQL environment. It verifies the block, settings page, shortcode, rendered request link and invalid-input handling.

## Not included

WooCommerce, confirming payments, wallets inside WordPress, the WordPress plugin store and Mainnet.
