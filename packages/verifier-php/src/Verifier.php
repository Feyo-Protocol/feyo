<?php

declare(strict_types=1);

namespace Feyo\Verifier;

use DateTimeImmutable;
use RuntimeException;
use Throwable;

const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
const MAX_STROOPS = '9223372036854775807';
const MAX_SAFE_INTEGER = 9007199254740991;
const MAX_BODY_BYTES = 8388608;

enum VerificationStatus: string
{
    case Verified = 'verified';
    case NotFound = 'not_found';
    case Failed = 'failed';
    case Mismatched = 'mismatched';
    case InvalidRequest = 'invalid_request';
    case Unavailable = 'unavailable';
    case Malformed = 'malformed';
}

final readonly class Asset
{
    public function __construct(
        public string $type,
        public string $code,
        public ?string $issuer = null,
    ) {
    }

    public static function native(): self
    {
        return new self('native', 'XLM');
    }

    public static function issued(string $code, string $issuer): self
    {
        return new self('issued', $code, $issuer);
    }

    /** @return array{type:string,code:string,issuer?:string} */
    public function toArray(): array
    {
        $asset = ['type' => $this->type, 'code' => $this->code];
        if ($this->issuer !== null) {
            $asset['issuer'] = $this->issuer;
        }
        return $asset;
    }
}

final readonly class ExpectedPayment
{
    public function __construct(
        public string $transactionHash,
        public string $source,
        public string $destination,
        public string $amountStroops,
        public Asset $asset,
    ) {
    }
}

final readonly class VerifiedEvidence
{
    public function __construct(
        public string $network,
        public string $networkPassphrase,
        public string $horizonUrl,
        public string $transactionHash,
        public int $ledger,
        public string $ledgerClosedAt,
        public string $operationId,
        public string $source,
        public string $destination,
        public string $amountStroops,
        public Asset $asset,
        public string $verifiedAt,
    ) {
    }

    /** @return array<string,mixed> */
    public function toArray(): array
    {
        return [
            'network' => $this->network,
            'networkPassphrase' => $this->networkPassphrase,
            'horizonUrl' => $this->horizonUrl,
            'transactionHash' => $this->transactionHash,
            'ledger' => $this->ledger,
            'ledgerClosedAt' => $this->ledgerClosedAt,
            'operationId' => $this->operationId,
            'source' => $this->source,
            'destination' => $this->destination,
            'amountStroops' => $this->amountStroops,
            'asset' => $this->asset->toArray(),
            'verifiedAt' => $this->verifiedAt,
        ];
    }
}

final readonly class VerificationResult
{
    /**
     * @param list<string> $mismatches
     */
    public function __construct(
        public VerificationStatus $status,
        public string $network,
        public ?string $transactionHash,
        public string $message,
        public ?int $ledger = null,
        public ?string $stage = null,
        public ?int $httpStatus = null,
        public array $mismatches = [],
        public int $paymentOperationCount = 0,
        public ?VerifiedEvidence $evidence = null,
    ) {
    }

    /** @return array<string,mixed> */
    public function toArray(): array
    {
        if ($this->status === VerificationStatus::Verified) {
            return ['status' => $this->status->value, 'evidence' => $this->evidence?->toArray()];
        }
        $result = ['status' => $this->status->value, 'network' => $this->network];
        foreach ([
            'transactionHash' => $this->transactionHash,
            'ledger' => $this->ledger,
            'stage' => $this->stage,
            'httpStatus' => $this->httpStatus,
            'mismatches' => $this->mismatches === [] ? null : $this->mismatches,
            'paymentOperationCount' => $this->paymentOperationCount === 0 ? null : $this->paymentOperationCount,
            'message' => $this->message,
        ] as $key => $value) {
            if ($value !== null) {
                $result[$key] = $value;
            }
        }
        return $result;
    }
}

final class Verifier
{
    /**
     * Checks one exact classic payment against the fixed Stellar Testnet Horizon.
     *
     * The optional underscored transport is only a deterministic fixture seam.
     * Production callers must omit it.
     *
     * @param null|callable(string,float):array{0:int,1:mixed} $_transport fixture tests only
     */
    public static function verifyPayment(
        ExpectedPayment $expected,
        float $timeoutSeconds = 10.0,
        ?callable $_transport = null,
    ): VerificationResult {
        $hash = strtolower($expected->transactionHash);
        if (!self::validExpected($expected, $timeoutSeconds)) {
            return self::make(VerificationStatus::InvalidRequest, null, 'Invalid expected payment.');
        }

        $deadline = microtime(true) + $timeoutSeconds;
        $stage = 'transaction';
        try {
            [$status, $tx] = self::read('/transactions/' . $hash, $deadline, $_transport);
            if ($status === 404) {
                return self::make(VerificationStatus::NotFound, $hash, 'Transaction may be pending or absent.');
            }
            if ($status < 200 || $status >= 300) {
                return self::unavailable($hash, $stage, $status, 'Transaction evidence unavailable.');
            }
            if (!self::validTransaction($tx, $hash)) {
                return self::malformed($hash, $stage);
            }
            if ($tx['successful'] !== true) {
                return self::make(VerificationStatus::Failed, $hash, 'Transaction failed on Testnet.', (int) $tx['ledger']);
            }

            $stage = 'operations';
            [$status, $payload] = self::read(
                '/transactions/' . $hash . '/operations?limit=200&order=asc',
                $deadline,
                $_transport,
            );
            if ($status < 200 || $status >= 300) {
                return self::unavailable($hash, $stage, $status, 'Operation evidence unavailable.');
            }
            if (!is_array($payload) || !isset($payload['_embedded']['records']) ||
                !is_array($payload['_embedded']['records']) ||
                count($payload['_embedded']['records']) !== $tx['operation_count']) {
                return self::malformed($hash, $stage);
            }

            $payments = [];
            $sawOther = false;
            foreach ($payload['_embedded']['records'] as $record) {
                $operation = self::parseOperation($record, $hash);
                if ($operation === false) {
                    return self::malformed($hash, $stage);
                }
                if ($operation === null) {
                    $sawOther = true;
                } else {
                    $payments[] = $operation;
                }
            }

            $mismatches = [];
            if ($payments === [] || $sawOther) {
                $mismatches[] = 'operation_type';
            }
            foreach ($payments as $operation) {
                $differences = [];
                if ($operation['source'] !== $expected->source) {
                    $differences[] = 'source';
                }
                if ($operation['destination'] !== $expected->destination) {
                    $differences[] = 'destination';
                }
                if ($operation['amountStroops'] !== self::normalizeStroops($expected->amountStroops)) {
                    $differences[] = 'amount';
                }
                if ($operation['asset'] !== $expected->asset->toArray()) {
                    $differences[] = 'asset';
                }
                if ($differences === []) {
                    return new VerificationResult(
                        VerificationStatus::Verified,
                        'testnet',
                        $hash,
                        'Exact payment operation verified on Stellar Testnet.',
                        evidence: new VerifiedEvidence(
                            'testnet',
                            NETWORK_PASSPHRASE,
                            HORIZON_URL,
                            $hash,
                            (int) $tx['ledger'],
                            $tx['created_at'],
                            $operation['operationId'],
                            $operation['source'],
                            $operation['destination'],
                            $operation['amountStroops'],
                            $expected->asset,
                            gmdate('Y-m-d\TH:i:s\Z'),
                        ),
                    );
                }
                foreach ($differences as $field) {
                    if (!in_array($field, $mismatches, true)) {
                        $mismatches[] = $field;
                    }
                }
            }
            return new VerificationResult(
                VerificationStatus::Mismatched,
                'testnet',
                $hash,
                'No exact payment operation matched.',
                (int) $tx['ledger'],
                mismatches: $mismatches,
                paymentOperationCount: count($payments),
            );
        } catch (Throwable) {
            return self::unavailable($hash, $stage, null, 'Could not check Testnet Horizon.');
        }
    }

    private static function validExpected(ExpectedPayment $expected, float $timeout): bool
    {
        return preg_match('/^[0-9a-fA-F]{64}$/D', $expected->transactionHash) === 1 &&
            self::isPublicKey($expected->source) &&
            self::parseDestination($expected->destination) !== null &&
            self::normalizeStroops($expected->amountStroops) !== null &&
            self::validAsset($expected->asset) &&
            is_finite($timeout) && $timeout > 0 && $timeout <= 60;
    }

    private static function validAsset(Asset $asset): bool
    {
        if ($asset->type === 'native') {
            return $asset->code === 'XLM' && $asset->issuer === null;
        }
        return $asset->type === 'issued' &&
            preg_match('/^[A-Za-z0-9]{1,12}$/D', $asset->code) === 1 &&
            $asset->issuer !== null && self::isPublicKey($asset->issuer);
    }

    private static function normalizeStroops(string $amount): ?string
    {
        if (preg_match('/^[0-9]+$/D', $amount) !== 1) {
            return null;
        }
        $normalized = ltrim($amount, '0');
        if ($normalized === '' || strlen($normalized) > strlen(MAX_STROOPS) ||
            (strlen($normalized) === strlen(MAX_STROOPS) && strcmp($normalized, MAX_STROOPS) > 0)) {
            return null;
        }
        return $normalized;
    }

    private static function validTransaction(mixed $value, string $hash): bool
    {
        if (!is_array($value) || !isset($value['hash'], $value['ledger'], $value['successful'],
            $value['created_at'], $value['source_account'], $value['operation_count'])) {
            return false;
        }
        if (!is_string($value['hash']) || strtolower($value['hash']) !== $hash ||
            !is_int($value['ledger']) || $value['ledger'] < 1 || $value['ledger'] > MAX_SAFE_INTEGER ||
            !is_bool($value['successful']) ||
            !is_string($value['created_at']) || self::validDate($value['created_at']) !== true ||
            !is_string($value['source_account']) || !self::isPublicKey($value['source_account']) ||
            !is_int($value['operation_count']) || $value['operation_count'] < 0 ||
            $value['operation_count'] > MAX_SAFE_INTEGER) {
            return false;
        }
        return true;
    }

    private static function validDate(string $value): bool
    {
        try {
            new DateTimeImmutable($value);
            return true;
        } catch (Throwable) {
            return false;
        }
    }

    /**
     * @return false|null|array{operationId:string,source:string,destination:string,amountStroops:string,asset:array<string,string>}
     */
    private static function parseOperation(mixed $record, string $hash): array|false|null
    {
        if (!is_array($record) || !isset($record['transaction_hash'], $record['transaction_successful'],
            $record['source_account'], $record['type']) ||
            !is_string($record['transaction_hash']) || strtolower($record['transaction_hash']) !== $hash ||
            $record['transaction_successful'] !== true ||
            !is_string($record['source_account']) || !self::isPublicKey($record['source_account']) ||
            !is_string($record['type']) || $record['type'] === '') {
            return false;
        }
        if ($record['type'] !== 'payment') {
            return null;
        }
        if (!isset($record['id'], $record['from'], $record['to'], $record['amount'], $record['asset_type']) ||
            !is_string($record['id']) || $record['id'] === '' ||
            !is_string($record['from']) || !self::isPublicKey($record['from']) ||
            $record['from'] !== $record['source_account'] || !is_string($record['to']) ||
            !is_string($record['amount'])) {
            return false;
        }
        $destination = self::parseHorizonDestination($record);
        $amount = self::parseAmount($record['amount']);
        $asset = self::parseOperationAsset($record);
        if ($destination === null || $amount === null || $asset === null) {
            return false;
        }
        return [
            'operationId' => $record['id'],
            'source' => $record['from'],
            'destination' => $destination,
            'amountStroops' => $amount,
            'asset' => $asset,
        ];
    }

    private static function parseHorizonDestination(array $record): ?string
    {
        $legacy = self::parseDestination($record['to']);
        if ($legacy === null) {
            return null;
        }
        $hasMuxed = array_key_exists('to_muxed', $record) || array_key_exists('to_muxed_id', $record);
        if (!$hasMuxed) {
            return $legacy['full'];
        }
        if (!isset($record['to_muxed']) || !is_string($record['to_muxed'])) {
            return null;
        }
        $muxed = self::parseDestination($record['to_muxed']);
        if ($muxed === null || $muxed['base'] !== $legacy['base']) {
            return null;
        }
        if (array_key_exists('to_muxed_id', $record)) {
            $id = is_int($record['to_muxed_id'])
                ? (string) $record['to_muxed_id']
                : $record['to_muxed_id'];
            if (!is_string($id) || !preg_match('/^(?:0|[1-9][0-9]{0,19})$/D', $id) ||
                $id !== $muxed['id']) {
                return null;
            }
        }
        return $muxed['full'];
    }

    /** @return array{type:string,code:string,issuer?:string}|null */
    private static function parseOperationAsset(array $record): ?array
    {
        if ($record['asset_type'] === 'native') {
            if (array_key_exists('asset_code', $record) || array_key_exists('asset_issuer', $record)) {
                return null;
            }
            return ['type' => 'native', 'code' => 'XLM'];
        }
        if (!in_array($record['asset_type'], ['credit_alphanum4', 'credit_alphanum12'], true) ||
            !isset($record['asset_code'], $record['asset_issuer']) ||
            !is_string($record['asset_code']) || !is_string($record['asset_issuer']) ||
            preg_match('/^[A-Za-z0-9]{1,12}$/D', $record['asset_code']) !== 1 ||
            strlen($record['asset_code']) > ($record['asset_type'] === 'credit_alphanum4' ? 4 : 12) ||
            !self::isPublicKey($record['asset_issuer'])) {
            return null;
        }
        return ['type' => 'issued', 'code' => $record['asset_code'], 'issuer' => $record['asset_issuer']];
    }

    private static function parseAmount(string $value): ?string
    {
        if (!preg_match('/^([0-9]+)(?:\.([0-9]{1,7}))?$/D', $value, $matches)) {
            return null;
        }
        $whole = ltrim($matches[1], '0');
        $whole = $whole === '' ? '0' : $whole;
        if (strlen($whole) > 12) {
            return null;
        }
        $fraction = str_pad($matches[2] ?? '', 7, '0');
        return self::normalizeStroops($whole . $fraction);
    }

    /** @return array{base:string,full:string,id:string|null}|null */
    private static function parseDestination(string $value): ?array
    {
        $public = self::decodeStrKey($value, 48, 32);
        if ($public !== null) {
            return ['base' => $value, 'full' => $value, 'id' => null];
        }
        $muxed = self::decodeStrKey($value, 96, 40);
        if ($muxed === null) {
            return null;
        }
        $base = self::encodePublicKey(substr($muxed, 0, 32));
        $idBytes = substr($muxed, 32, 8);
        $id = self::unsignedBytesToDecimal($idBytes);
        return ['base' => $base, 'full' => $value, 'id' => $id];
    }

    private static function isPublicKey(string $value): bool
    {
        return self::decodeStrKey($value, 48, 32) !== null;
    }

    private static function decodeStrKey(string $value, int $version, int $payloadSize): ?string
    {
        if (strlen($value) !== (int) ceil(($payloadSize + 3) * 8 / 5) ||
            preg_match('/^[A-Z2-7]+$/D', $value) !== 1) {
            return null;
        }
        $decoded = self::base32Decode($value);
        if ($decoded === null || strlen($decoded) !== $payloadSize + 3 || ord($decoded[0]) !== $version) {
            return null;
        }
        $body = substr($decoded, 0, -2);
        $checksum = substr($decoded, -2);
        $computed = self::crc16Xmodem($body);
        if (ord($checksum[0]) !== ($computed & 0xff) || ord($checksum[1]) !== (($computed >> 8) & 0xff)) {
            return null;
        }
        return self::base32Encode($decoded) === $value ? substr($decoded, 1, $payloadSize) : null;
    }

    private static function base32Decode(string $encoded): ?string
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        $buffer = 0;
        $bits = 0;
        $output = '';
        for ($i = 0, $length = strlen($encoded); $i < $length; $i++) {
            $index = strpos($alphabet, $encoded[$i]);
            if ($index === false) {
                return null;
            }
            $buffer = ($buffer << 5) | $index;
            $bits += 5;
            if ($bits >= 8) {
                $bits -= 8;
                $output .= chr(($buffer >> $bits) & 0xff);
                $buffer &= (1 << $bits) - 1;
            }
        }
        if ($bits > 0 && ($buffer & ((1 << $bits) - 1)) !== 0) {
            return null;
        }
        return $output;
    }

    private static function base32Encode(string $value): string
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        $buffer = 0;
        $bits = 0;
        $output = '';
        for ($i = 0, $length = strlen($value); $i < $length; $i++) {
            $buffer = ($buffer << 8) | ord($value[$i]);
            $bits += 8;
            while ($bits >= 5) {
                $bits -= 5;
                $output .= $alphabet[($buffer >> $bits) & 31];
                $buffer &= (1 << $bits) - 1;
            }
        }
        if ($bits > 0) {
            $output .= $alphabet[($buffer << (5 - $bits)) & 31];
        }
        return $output;
    }

    private static function encodePublicKey(string $payload): string
    {
        $body = chr(48) . $payload;
        $crc = self::crc16Xmodem($body);
        return self::base32Encode($body . chr($crc & 0xff) . chr(($crc >> 8) & 0xff));
    }

    private static function crc16Xmodem(string $value): int
    {
        $crc = 0;
        for ($i = 0, $length = strlen($value); $i < $length; $i++) {
            $crc ^= ord($value[$i]) << 8;
            for ($bit = 0; $bit < 8; $bit++) {
                $crc = ($crc & 0x8000) !== 0 ? (($crc << 1) ^ 0x1021) : ($crc << 1);
                $crc &= 0xffff;
            }
        }
        return $crc;
    }

    private static function unsignedBytesToDecimal(string $bytes): string
    {
        $decimal = '0';
        for ($i = 0, $length = strlen($bytes); $i < $length; $i++) {
            $carry = ord($bytes[$i]);
            $digits = '';
            for ($j = strlen($decimal) - 1; $j >= 0; $j--) {
                $value = ((int) $decimal[$j] * 256) + $carry;
                $digits = (string) ($value % 10) . $digits;
                $carry = intdiv($value, 10);
            }
            while ($carry > 0) {
                $digits = (string) ($carry % 10) . $digits;
                $carry = intdiv($carry, 10);
            }
            $decimal = ltrim($digits, '0');
            $decimal = $decimal === '' ? '0' : $decimal;
        }
        return $decimal;
    }

    /**
     * @return array{0:int,1:mixed}
     */
    private static function read(string $path, float $deadline, ?callable $transport): array
    {
        $remaining = $deadline - microtime(true);
        if ($remaining <= 0) {
            throw new RuntimeException('Horizon verification timed out.');
        }
        if ($transport !== null) {
            $response = $transport($path, $remaining);
            if (!is_array($response) || count($response) !== 2 || !is_int($response[0])) {
                throw new RuntimeException('Invalid fixture transport response.');
            }
            return [$response[0], $response[1]];
        }
        if (!function_exists('curl_init')) {
            throw new RuntimeException('The PHP cURL extension is required.');
        }
        $body = '';
        $overflow = false;
        $curl = curl_init(HORIZON_URL . $path);
        if ($curl === false) {
            throw new RuntimeException('Could not initialize the Testnet request.');
        }
        curl_setopt_array($curl, [
            CURLOPT_HTTPGET => true,
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_CONNECTTIMEOUT_MS => max(1, (int) ($remaining * 1000)),
            CURLOPT_TIMEOUT_MS => max(1, (int) ($remaining * 1000)),
            CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body, &$overflow): int {
                if (strlen($body) + strlen($chunk) > MAX_BODY_BYTES) {
                    $overflow = true;
                    return 0;
                }
                $body .= $chunk;
                return strlen($chunk);
            },
        ]);
        $ok = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        $error = curl_error($curl);
        curl_close($curl);
        if ($ok === false) {
            throw new RuntimeException($overflow ? 'Horizon response exceeded the size limit.' : $error);
        }
        if ($status < 200 || $status >= 300) {
            return [$status, null];
        }
        return [$status, json_decode($body, true, 512, JSON_THROW_ON_ERROR)];
    }

    private static function make(
        VerificationStatus $status,
        ?string $hash,
        string $message,
        ?int $ledger = null,
    ): VerificationResult {
        return new VerificationResult($status, 'testnet', $hash, $message, $ledger);
    }

    private static function malformed(string $hash, string $stage): VerificationResult
    {
        return new VerificationResult(
            VerificationStatus::Malformed,
            'testnet',
            $hash,
            'Malformed Horizon evidence.',
            stage: $stage,
        );
    }

    private static function unavailable(
        ?string $hash,
        string $stage,
        ?int $httpStatus,
        string $message,
    ): VerificationResult {
        return new VerificationResult(
            VerificationStatus::Unavailable,
            'testnet',
            $hash,
            $message,
            stage: $stage,
            httpStatus: $httpStatus,
        );
    }
}
