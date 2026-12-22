# PHP Testnet payment verifier

This dependency-light PHP 8.2+ package verifies one exact classic payment
against the fixed Stellar Testnet Horizon endpoint. It never signs, submits,
or uses Mainnet.

```php
<?php
require_once __DIR__ . '/src/Verifier.php';

use Feyo\Verifier\Asset;
use Feyo\Verifier\ExpectedPayment;
use Feyo\Verifier\Verifier;

$expected = new ExpectedPayment(
    strtolower($transactionHash),
    $expectedSource,
    $expectedDestination,
    '125000000', // Exact integer stroops, represented as text.
    Asset::native(),
);
$result = Verifier::verifyPayment($expected);
if ($result->status->value === 'verified') {
    // The operation matched the expected Testnet payment.
} else {
    // Every other result, including not_found and unavailable, is not paid.
}
```

Amounts are positive integer stroops as decimal strings, never floats. Issued
assets require the exact code and issuer. Only `verified` includes matching
transaction and operation evidence. `not_found` may mean that Horizon has not
indexed the transaction yet; a timeout or transport failure is
`unavailable`, not a failed payment. Transport is fixed to HTTPS
`horizon-testnet.stellar.org`, redirects are disabled, TLS certificate and
hostname verification stay enabled, requests are bounded, and response bodies
are limited.

## Receiving-page example

The plain PHP example accepts only a transaction hash. The expected source,
destination, amount, and asset are server configuration, not customer input.
Configure these variables before starting the local example:

```sh
export FEYO_EXPECTED_SOURCE=G...
export FEYO_EXPECTED_DESTINATION=G...
export FEYO_EXPECTED_AMOUNT_STROOPS=125000000
export FEYO_EXPECTED_ASSET_TYPE=native
export FEYO_EXPECTED_ASSET_CODE=XLM
export FEYO_USED_HASHES_FILE=/path/outside-the-web-root/used-hashes.json
php -S 127.0.0.1:8080 -t packages/verifier-php/examples/receiving-page
```

For an issued asset set `FEYO_EXPECTED_ASSET_TYPE=issued`, the exact code, and
`FEYO_EXPECTED_ASSET_ISSUER`. Keep the used-hash file outside the document root
and protect it with normal server filesystem permissions. The example uses an
exclusive lock and an atomic replacement so two requests cannot claim one hash
at the same time. It is not a full order, identity, inventory, or fulfillment
system. Escape all rendered values and never treat an unknown or mismatched
result as paid.

Run the shared fixture and example tests with:

```sh
php packages/verifier-php/tests/run.php
```
