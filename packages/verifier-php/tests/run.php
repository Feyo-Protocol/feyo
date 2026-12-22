<?php

declare(strict_types=1);

require_once dirname(__DIR__) . '/src/Verifier.php';
require_once dirname(__DIR__) . '/examples/receiving-page/receiver.php';

use Feyo\Verifier\Asset;
use Feyo\Verifier\ExpectedPayment;
use Feyo\Verifier\VerificationStatus;
use Feyo\Verifier\Verifier;
use function Feyo\VerifierExample\escapeHtml;
use function Feyo\VerifierExample\verifyClaim;

function assertSameValue(mixed $expected, mixed $actual, string $message): void
{
    if ($expected !== $actual) {
        throw new RuntimeException($message . ': expected ' . var_export($expected, true) . ', got ' . var_export($actual, true));
    }
}

$fixturesPath = dirname(__DIR__, 3) . '/packages/verifier-python/fixtures/shared-payment-cases.json';
$fixtures = json_decode((string) file_get_contents($fixturesPath), true, 512, JSON_THROW_ON_ERROR);
foreach ($fixtures as $fixture) {
    $assetInput = $fixture['expected']['asset'];
    $asset = $assetInput['type'] === 'native'
        ? Asset::native()
        : Asset::issued($assetInput['code'], $assetInput['issuer']);
    $expected = new ExpectedPayment(
        $fixture['expected']['transactionHash'],
        $fixture['expected']['source'],
        $fixture['expected']['destination'],
        $fixture['expected']['amountStroops'],
        $asset,
    );
    $requests = [];
    $transport = static function (string $path, float $timeout) use (&$requests, $fixture): array {
        $requests[] = $path;
        if ($timeout <= 0) {
            throw new RuntimeException('The request deadline was exhausted.');
        }
        if (($fixture['offline'] ?? false) === true) {
            throw new RuntimeException('offline fixture');
        }
        if (str_ends_with($path, '/operations?limit=200&order=asc')) {
            return [$fixture['opsStatus'], $fixture['ops']];
        }
        return [$fixture['txStatus'], $fixture['tx']];
    };
    $result = Verifier::verifyPayment($expected, 10.0, $transport);
    assertSameValue($fixture['status'], $result->status->value, 'shared case ' . $fixture['name']);
    if ($result->status === VerificationStatus::Verified) {
        assertSameValue($fixture['expected']['amountStroops'], $result->evidence?->amountStroops, 'evidence amount');
        assertSameValue($fixture['expected']['asset'], $result->evidence?->asset->toArray(), 'evidence asset');
        assertSameValue(2, count($requests), 'verified request count');
    }
    if ($result->status === VerificationStatus::Mismatched) {
        assertSameValue($fixture['mismatches'], $result->mismatches, 'mismatches');
    }
    if ($result->status === VerificationStatus::InvalidRequest) {
        assertSameValue(0, count($requests), 'invalid requests are rejected before Horizon');
    }
}

$bad = Verifier::verifyPayment(new ExpectedPayment(
    'not-a-hash',
    'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',
    '0',
    Asset::native(),
), 10.0, static fn (): array => throw new RuntimeException('invalid request made an HTTP call'));
assertSameValue(VerificationStatus::InvalidRequest, $bad->status, 'bad input status');
assertSameValue('&lt;script&gt;&quot;&#039;&amp;', escapeHtml('<script>"\'&'), 'HTML output escaping');

$temporaryDirectory = sys_get_temp_dir() . '/feyo-php-verifier-' . bin2hex(random_bytes(8));
$usedHashesPath = $temporaryDirectory . '/used.json';
$hash = str_repeat('ab', 32);
$expected = new ExpectedPayment(
    $hash,
    'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',
    '125000000',
    Asset::native(),
);
$tx = [
    'hash' => $hash,
    'ledger' => 42,
    'successful' => true,
    'created_at' => '2026-12-01T00:00:00Z',
    'source_account' => $expected->source,
    'operation_count' => 1,
];
$operation = [
    'id' => '1',
    'transaction_hash' => $hash,
    'transaction_successful' => true,
    'source_account' => $expected->source,
    'type' => 'payment',
    'from' => $expected->source,
    'to' => $expected->destination,
    'amount' => '12.5000000',
    'asset_type' => 'native',
];
$calls = 0;
$transport = static function (string $path) use (&$calls, $tx, $operation): array {
    $calls++;
    return str_contains($path, '/operations?')
        ? [200, ['_embedded' => ['records' => [$operation]]]]
        : [200, $tx];
};
try {
    $first = verifyClaim($expected, $usedHashesPath, $transport);
    assertSameValue('verified', $first['status'], 'first example claim');
    assertSameValue(true, is_file($usedHashesPath), 'used hash persisted');
    $second = verifyClaim($expected, $usedHashesPath, $transport);
    assertSameValue('already_used', $second['status'], 'duplicate hash refused');
    assertSameValue(2, $calls, 'duplicate hash does not call Horizon');
} finally {
    foreach (glob($temporaryDirectory . '/*') ?: [] as $path) {
        unlink($path);
    }
    if (is_dir($temporaryDirectory)) {
        rmdir($temporaryDirectory);
    }
}

echo 'PHP verifier shared fixtures and receiving-page checks passed (' . count($fixtures) . " shared cases).\n";
