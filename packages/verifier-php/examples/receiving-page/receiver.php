<?php

declare(strict_types=1);

namespace Feyo\VerifierExample;

use Feyo\Verifier\ExpectedPayment;
use Feyo\Verifier\VerificationResult;
use Feyo\Verifier\VerificationStatus;
use Feyo\Verifier\Verifier;
use RuntimeException;
use Throwable;

/**
 * Claims one verified hash under an exclusive lock. A hash is remembered only
 * after independent verification succeeds; persistence errors fail closed.
 *
 * @return array{status:string,result:?VerificationResult}
 */
function verifyClaim(
    ExpectedPayment $expected,
    string $usedHashesPath,
    ?callable $transport = null,
): array {
    $directory = dirname($usedHashesPath);
    if (!is_dir($directory) && !mkdir($directory, 0700, true) && !is_dir($directory)) {
        throw new RuntimeException('Could not create the local used-hash directory.');
    }
    $lock = fopen($usedHashesPath . '.lock', 'c+');
    if ($lock === false) {
        throw new RuntimeException('Could not open the local used-hash lock.');
    }
    try {
        if (!flock($lock, LOCK_EX)) {
            throw new RuntimeException('Could not lock the local used-hash store.');
        }
        $used = readUsedHashes($usedHashesPath);
        $hash = strtolower($expected->transactionHash);
        if (in_array($hash, $used, true)) {
            return ['status' => 'already_used', 'result' => null];
        }

        $result = Verifier::verifyPayment($expected, 10.0, $transport);
        if ($result->status !== VerificationStatus::Verified) {
            return ['status' => $result->status->value, 'result' => $result];
        }

        $used[] = $hash;
        writeUsedHashesAtomically($usedHashesPath, $used);
        return ['status' => 'verified', 'result' => $result];
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** Escapes every value rendered from a request, configuration, or verifier result. */
function escapeHtml(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** @return list<string> */
function readUsedHashes(string $path): array
{
    if (!is_file($path)) {
        return [];
    }
    $contents = file_get_contents($path);
    if ($contents === false) {
        throw new RuntimeException('Could not read the local used-hash store.');
    }
    try {
        $values = json_decode($contents, true, 512, JSON_THROW_ON_ERROR);
    } catch (Throwable $error) {
        throw new RuntimeException('The local used-hash store is invalid.', 0, $error);
    }
    if (!is_array($values) || !array_is_list($values)) {
        throw new RuntimeException('The local used-hash store has an unexpected shape.');
    }
    foreach ($values as $hash) {
        if (!is_string($hash) || preg_match('/^[0-9a-f]{64}$/D', $hash) !== 1) {
            throw new RuntimeException('The local used-hash store contains an invalid entry.');
        }
    }
    return $values;
}

/** @param list<string> $hashes */
function writeUsedHashesAtomically(string $path, array $hashes): void
{
    $temporary = $path . '.' . bin2hex(random_bytes(8)) . '.tmp';
    $handle = fopen($temporary, 'xb');
    if ($handle === false) {
        throw new RuntimeException('Could not create a temporary used-hash file.');
    }
    try {
        $contents = json_encode(array_values(array_unique($hashes)), JSON_THROW_ON_ERROR);
        $offset = 0;
        while ($offset < strlen($contents)) {
            $written = fwrite($handle, substr($contents, $offset));
            if ($written === false || $written === 0) {
                throw new RuntimeException('Could not persist the used-hash file.');
            }
            $offset += $written;
        }
        if (!fflush($handle) || (function_exists('fsync') && !fsync($handle))) {
            throw new RuntimeException('Could not persist the used-hash file.');
        }
        if (!rename($temporary, $path)) {
            throw new RuntimeException('Could not atomically replace the used-hash file.');
        }
    } catch (Throwable $error) {
        if (is_file($temporary) && !unlink($temporary)) {
            throw new RuntimeException('Could not remove a partial used-hash file.', 0, $error);
        }
        throw $error;
    } finally {
        fclose($handle);
    }
}
