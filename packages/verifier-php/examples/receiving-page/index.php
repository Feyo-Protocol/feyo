<?php

declare(strict_types=1);

require_once dirname(__DIR__, 2) . '/src/Verifier.php';
require_once __DIR__ . '/receiver.php';

use Feyo\Verifier\Asset;
use Feyo\Verifier\ExpectedPayment;

$hash = isset($_POST['transaction_hash']) && is_string($_POST['transaction_hash'])
    ? $_POST['transaction_hash']
    : '';
$claim = null;
$configurationError = null;
$message = null;
$status = null;

try {
    $source = getenv('FEYO_EXPECTED_SOURCE') ?: '';
    $destination = getenv('FEYO_EXPECTED_DESTINATION') ?: '';
    $amountStroops = getenv('FEYO_EXPECTED_AMOUNT_STROOPS') ?: '';
    $assetType = getenv('FEYO_EXPECTED_ASSET_TYPE') ?: 'native';
    $assetCode = getenv('FEYO_EXPECTED_ASSET_CODE') ?: ($assetType === 'native' ? 'XLM' : '');
    $issuer = getenv('FEYO_EXPECTED_ASSET_ISSUER') ?: null;
    if ($source === '' || $destination === '' || $amountStroops === '') {
        throw new RuntimeException('Configure the expected source, destination, and amount in server environment variables.');
    }
    $asset = $assetType === 'native'
        ? Asset::native()
        : Asset::issued($assetCode, $issuer ?? '');
    $expected = new ExpectedPayment($hash, $source, $destination, $amountStroops, $asset);

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $usedHashesPath = getenv('FEYO_USED_HASHES_FILE') ?:
            dirname(__DIR__, 2) . '/var/used-hashes.json';
        $claim = Feyo\VerifierExample\verifyClaim($expected, $usedHashesPath);
        $status = $claim['status'];
        $message = $claim['result']?->message ?? 'This transaction hash was already used; no second order was marked paid.';
    }
} catch (Throwable $error) {
    $configurationError = $error->getMessage();
}

$e = Feyo\VerifierExample\escapeHtml(...);
?>
<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Testnet payment check example</title>
</head>
<body>
    <main>
        <h1>Check a Stellar Testnet payment</h1>
        <p>This example checks a hash against server-configured expected details. Testnet assets have no monetary value.</p>
        <p>Only a verified exact Testnet payment is accepted. Not found, mismatched, unavailable, malformed, or failed is not paid.</p>
        <?php if ($configurationError !== null): ?>
            <p role="alert"><?= $e($configurationError) ?></p>
        <?php endif; ?>
        <form method="post">
            <label for="transaction_hash">Transaction hash</label>
            <input id="transaction_hash" name="transaction_hash" required pattern="[a-fA-F0-9]{64}" maxlength="64" value="<?= $e($hash) ?>">
            <button type="submit">Check payment</button>
        </form>
        <?php if ($status !== null): ?>
            <section aria-live="polite">
                <h2><?= $e($status) ?></h2>
                <p><?= $e($message ?? 'Could not check the payment.') ?></p>
                <?php if ($status === 'verified'): ?>
                    <p>Verified on Stellar Testnet for the configured payment. Do not treat this example as a complete order or fulfillment system.</p>
                <?php else: ?>
                    <p>Payment is not confirmed. An unknown result is not proof of failure; do not pay again until the original hash is checked.</p>
                <?php endif; ?>
            </section>
        <?php endif; ?>
    </main>
</body>
</html>
