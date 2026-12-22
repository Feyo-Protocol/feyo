// Package verifier checks exact Stellar Testnet classic-payment evidence.
package verifier

import (
	"context"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	HorizonURL        = "https://horizon-testnet.stellar.org"
	NetworkPassphrase = "Test SDF Network ; September 2015"
	maxBodyBytes      = 8 << 20
	maxStroops        = int64(math.MaxInt64)
	maxSafeInteger    = int64(1<<53 - 1)
	defaultTimeout    = 10 * time.Second
)

var (
	hashPattern   = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)
	codePattern   = regexp.MustCompile(`^[A-Za-z0-9]{1,12}$`)
	amountPattern = regexp.MustCompile(`^([0-9]+)(?:\.([0-9]{1,7}))?$`)
	base32NoPad   = base32.StdEncoding.WithPadding(base32.NoPadding)
)

// Asset identifies native XLM or an issued asset by both code and issuer.
type Asset struct {
	Type   string `json:"type"`
	Code   string `json:"code"`
	Issuer string `json:"issuer,omitempty"`
}

// ExpectedPayment is the exact payment that must appear in successful ledger evidence.
type ExpectedPayment struct {
	TransactionHash string
	Source          string
	Destination     string
	AmountStroops   int64
	Asset           Asset
}

// Evidence describes the independently retrieved operation that matched.
type Evidence struct {
	Network           string    `json:"network"`
	NetworkPassphrase string    `json:"networkPassphrase"`
	HorizonURL        string    `json:"horizonUrl"`
	TransactionHash   string    `json:"transactionHash"`
	Ledger            int64     `json:"ledger"`
	LedgerClosedAt    string    `json:"ledgerClosedAt"`
	OperationID       string    `json:"operationId"`
	Source            string    `json:"source"`
	Destination       string    `json:"destination"`
	AmountStroops     string    `json:"amountStroops"`
	Asset             Asset     `json:"asset"`
	VerifiedAt        time.Time `json:"verifiedAt"`
}

// Result has the same status vocabulary as the TypeScript and Python verifiers.
// Only verified includes independently retrieved exact-match evidence.
type Result struct {
	Status                string    `json:"status"`
	Network               string    `json:"network,omitempty"`
	TransactionHash       string    `json:"transactionHash,omitempty"`
	Ledger                int64     `json:"ledger,omitempty"`
	Stage                 string    `json:"stage,omitempty"`
	HTTPStatus            int       `json:"httpStatus,omitempty"`
	Mismatches            []string  `json:"mismatches,omitempty"`
	PaymentOperationCount int       `json:"paymentOperationCount,omitempty"`
	Message               string    `json:"message,omitempty"`
	Evidence              *Evidence `json:"evidence,omitempty"`
}

type transaction struct {
	Hash           string
	Ledger         int64
	Successful     bool
	CreatedAt      string
	SourceAccount  string
	OperationCount int64
}

type paymentOperation struct {
	id          string
	source      string
	destination string
	amount      int64
	asset       Asset
}

type destination struct {
	base string
	full string
	id   string
}

type verifier struct {
	endpoint string
	client   *http.Client
	now      func() time.Time
}

// VerifyPayment reads the requested hash and its operations from the fixed public Testnet Horizon.
func VerifyPayment(ctx context.Context, expected ExpectedPayment) Result {
	return newVerifier(HorizonURL, newHTTPClient(), time.Now).verify(ctx, expected)
}

func newHTTPClient() *http.Client {
	return &http.Client{
		Timeout: defaultTimeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func newVerifier(endpoint string, client *http.Client, now func() time.Time) verifier {
	return verifier{endpoint: strings.TrimRight(endpoint, "/"), client: client, now: now}
}

func invalid(_ string) Result {
	return Result{Status: "invalid_request", Network: "testnet", Message: "Invalid expected payment."}
}

func result(status, hash, message string) Result {
	return Result{Status: status, Network: "testnet", TransactionHash: hash, Message: message}
}

func (v verifier) verify(parent context.Context, input ExpectedPayment) Result {
	if !validExpected(input) {
		return invalid(input.TransactionHash)
	}
	hash := strings.ToLower(input.TransactionHash)
	expected := input
	expected.TransactionHash = hash

	ctx, cancel := context.WithTimeout(parent, defaultTimeout)
	defer cancel()

	status, payload, err := v.getJSON(ctx, "/transactions/"+hash)
	if err != nil {
		return unavailable(hash, "transaction", 0, "Could not check Stellar Testnet Horizon.")
	}
	if status == http.StatusNotFound {
		return result("not_found", hash, "Transaction may be pending or absent.")
	}
	if status < 200 || status >= 300 {
		return unavailable(hash, "transaction", status, "Transaction evidence unavailable.")
	}

	tx, ok := parseTransaction(payload, hash)
	if !ok {
		return malformed(hash, "transaction", "Malformed Horizon evidence.")
	}
	if !tx.Successful {
		out := result("failed", hash, "Transaction failed on Testnet.")
		out.Ledger = tx.Ledger
		return out
	}

	status, payload, err = v.getJSON(ctx, "/transactions/"+hash+"/operations?limit=200&order=asc")
	if err != nil {
		return unavailable(hash, "operations", 0, "Could not check Stellar Testnet Horizon.")
	}
	if status < 200 || status >= 300 {
		return unavailable(hash, "operations", status, "Operation evidence unavailable.")
	}
	ops, ok := operationRecords(payload)
	if !ok || int64(len(ops)) != tx.OperationCount {
		return malformed(hash, "operations", "Malformed Horizon evidence.")
	}

	payments := make([]paymentOperation, 0, len(ops))
	sawOther := false
	for _, raw := range ops {
		op, kind, valid := parseOperation(raw, hash)
		if !valid {
			return malformed(hash, "operations", "Malformed Horizon evidence.")
		}
		if kind == "payment" {
			payments = append(payments, op)
		} else {
			sawOther = true
		}
	}

	mismatches := make([]string, 0, 5)
	if len(payments) == 0 || sawOther {
		mismatches = append(mismatches, "operation_type")
	}
	for _, op := range payments {
		differences := make([]string, 0, 4)
		if op.source != expected.Source {
			differences = append(differences, "source")
		}
		if op.destination != expected.Destination {
			differences = append(differences, "destination")
		}
		if op.amount != expected.AmountStroops {
			differences = append(differences, "amount")
		}
		if op.asset != expected.Asset {
			differences = append(differences, "asset")
		}
		if len(differences) == 0 {
			return Result{
				Status: "verified",
				Evidence: &Evidence{
					Network:           "testnet",
					NetworkPassphrase: NetworkPassphrase,
					HorizonURL:        HorizonURL,
					TransactionHash:   hash,
					Ledger:            tx.Ledger,
					LedgerClosedAt:    tx.CreatedAt,
					OperationID:       op.id,
					Source:            op.source,
					Destination:       op.destination,
					AmountStroops:     strconv.FormatInt(op.amount, 10),
					Asset:             op.asset,
					VerifiedAt:        v.now().UTC(),
				},
			}
		}
		for _, field := range differences {
			if !contains(mismatches, field) {
				mismatches = append(mismatches, field)
			}
		}
	}
	out := result("mismatched", hash, "No exact payment operation matched.")
	out.Ledger = tx.Ledger
	out.Mismatches = mismatches
	out.PaymentOperationCount = len(payments)
	return out
}

func (v verifier) getJSON(ctx context.Context, path string) (int, any, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, v.endpoint+path, nil)
	if err != nil {
		return 0, nil, err
	}
	request.Header.Set("Accept", "application/json")
	response, err := v.client.Do(request)
	if err != nil {
		return 0, nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return response.StatusCode, nil, nil
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxBodyBytes+1))
	if err != nil {
		return 0, nil, err
	}
	if len(body) > maxBodyBytes {
		return 0, nil, errors.New("Horizon response exceeded the size limit")
	}
	var payload any
	decoder := json.NewDecoder(strings.NewReader(string(body)))
	decoder.UseNumber()
	if err := decoder.Decode(&payload); err != nil {
		return 0, nil, err
	}
	if decoder.Decode(new(any)) != io.EOF {
		return 0, nil, errors.New("Horizon response contained trailing JSON")
	}
	return response.StatusCode, payload, nil
}

func validExpected(input ExpectedPayment) bool {
	return hashPattern.MatchString(input.TransactionHash) &&
		isPublicKey(input.Source) &&
		isDestination(input.Destination) &&
		input.AmountStroops > 0 &&
		input.AmountStroops <= maxStroops &&
		validAsset(input.Asset)
}

func validAsset(asset Asset) bool {
	if asset.Type == "native" {
		return asset.Code == "XLM" && asset.Issuer == ""
	}
	return asset.Type == "issued" && codePattern.MatchString(asset.Code) && isPublicKey(asset.Issuer)
}

func isRecord(value any) (map[string]any, bool) {
	record, ok := value.(map[string]any)
	return record, ok
}

func isSafeInteger(value any, minimum int64) (int64, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	parsed, err := strconv.ParseInt(string(number), 10, 64)
	return parsed, err == nil && parsed >= minimum && parsed <= maxSafeInteger
}

func parseTransaction(value any, expectedHash string) (transaction, bool) {
	record, ok := isRecord(value)
	if !ok {
		return transaction{}, false
	}
	hash, hashOK := record["hash"].(string)
	ledger, ledgerOK := isSafeInteger(record["ledger"], 1)
	successful, successOK := record["successful"].(bool)
	createdAt, dateOK := record["created_at"].(string)
	_, dateErr := time.Parse(time.RFC3339Nano, createdAt)
	source, sourceOK := record["source_account"].(string)
	count, countOK := isSafeInteger(record["operation_count"], 0)
	if !hashOK || !strings.EqualFold(hash, expectedHash) || !ledgerOK ||
		!successOK || !dateOK || dateErr != nil || !sourceOK ||
		!isPublicKey(source) || !countOK {
		return transaction{}, false
	}
	return transaction{Hash: expectedHash, Ledger: ledger, Successful: successful, CreatedAt: createdAt, SourceAccount: source, OperationCount: count}, true
}

func operationRecords(value any) ([]any, bool) {
	root, ok := isRecord(value)
	if !ok {
		return nil, false
	}
	embedded, ok := isRecord(root["_embedded"])
	if !ok {
		return nil, false
	}
	records, ok := embedded["records"].([]any)
	return records, ok
}

func parseOperation(value any, expectedHash string) (paymentOperation, string, bool) {
	record, ok := isRecord(value)
	if !ok {
		return paymentOperation{}, "", false
	}
	hash, hashOK := record["transaction_hash"].(string)
	successful, successOK := record["transaction_successful"].(bool)
	sourceAccount, sourceOK := record["source_account"].(string)
	kind, kindOK := record["type"].(string)
	if !hashOK || !strings.EqualFold(hash, expectedHash) || !successOK || !successful ||
		!sourceOK || !isPublicKey(sourceAccount) || !kindOK || kind == "" {
		return paymentOperation{}, "", false
	}
	if kind != "payment" {
		return paymentOperation{}, "other", true
	}
	id, idOK := record["id"].(string)
	from, fromOK := record["from"].(string)
	to, toOK := record["to"].(string)
	if !idOK || id == "" || !fromOK || !isPublicKey(from) || from != sourceAccount || !toOK {
		return paymentOperation{}, "", false
	}
	dest, ok := parseDestination(to)
	if !ok {
		return paymentOperation{}, "", false
	}
	if muxedValue, exists := record["to_muxed"]; exists {
		muxedString, valid := muxedValue.(string)
		muxed, decoded := parseDestination(muxedString)
		if !valid || !decoded || muxed.base != dest.base {
			return paymentOperation{}, "", false
		}
		if muxedID, exists := record["to_muxed_id"]; exists {
			idString, valid := muxedID.(string)
			if number, isNumber := muxedID.(json.Number); isNumber {
				idString = string(number)
				valid = true
			}
			if !valid || idString != muxed.id {
				return paymentOperation{}, "", false
			}
		}
		dest = muxed
	} else if _, exists := record["to_muxed_id"]; exists {
		return paymentOperation{}, "", false
	}
	amountText, amountOK := record["amount"].(string)
	amount, amountValid := parseAmount(amountText)
	if !amountOK || !amountValid {
		return paymentOperation{}, "", false
	}
	asset, assetOK := parseOperationAsset(record)
	if !assetOK {
		return paymentOperation{}, "", false
	}
	return paymentOperation{id: id, source: from, destination: dest.full, amount: amount, asset: asset}, "payment", true
}

func parseOperationAsset(record map[string]any) (Asset, bool) {
	kind, ok := record["asset_type"].(string)
	if !ok {
		return Asset{}, false
	}
	if kind == "native" {
		_, hasCode := record["asset_code"]
		_, hasIssuer := record["asset_issuer"]
		return Asset{Type: "native", Code: "XLM"}, !hasCode && !hasIssuer
	}
	if kind != "credit_alphanum4" && kind != "credit_alphanum12" {
		return Asset{}, false
	}
	code, codeOK := record["asset_code"].(string)
	issuer, issuerOK := record["asset_issuer"].(string)
	maxLength := 12
	if kind == "credit_alphanum4" {
		maxLength = 4
	}
	asset := Asset{Type: "issued", Code: code, Issuer: issuer}
	return asset, codeOK && issuerOK && len(code) <= maxLength && validAsset(asset)
}

func parseAmount(value string) (int64, bool) {
	parts := amountPattern.FindStringSubmatch(value)
	if parts == nil {
		return 0, false
	}
	whole := strings.TrimLeft(parts[1], "0")
	if whole == "" {
		whole = "0"
	}
	if len(whole) > 12 {
		return 0, false
	}
	fraction := parts[2]
	fraction += strings.Repeat("0", 7-len(fraction))
	totalText := strings.TrimLeft(whole+fraction, "0")
	if totalText == "" {
		return 0, false
	}
	total, err := strconv.ParseInt(totalText, 10, 64)
	return total, err == nil && total > 0
}

func parseDestination(value string) (destination, bool) {
	if decodeStrKey(value, 48, 32) != nil {
		return destination{base: value, full: value}, true
	}
	payload := decodeStrKey(value, 96, 40)
	if payload == nil {
		return destination{}, false
	}
	return destination{
		base: stringFromPublicPayload(payload[:32]),
		full: value,
		id:   strconv.FormatUint(binary.BigEndian.Uint64(payload[32:]), 10),
	}, true
}

func isDestination(value string) bool {
	_, ok := parseDestination(value)
	return ok
}

func isPublicKey(value string) bool {
	return decodeStrKey(value, 48, 32) != nil
}

func decodeStrKey(value string, version byte, payloadSize int) []byte {
	expectedLength := ((payloadSize+3)*8 + 4) / 5
	if len(value) != expectedLength {
		return nil
	}
	decoded, err := base32NoPad.DecodeString(value)
	if err != nil || len(decoded) != payloadSize+3 || decoded[0] != version {
		return nil
	}
	checksum := crc16XModem(decoded[:len(decoded)-2])
	if decoded[len(decoded)-2] != byte(checksum) || decoded[len(decoded)-1] != byte(checksum>>8) {
		return nil
	}
	encoded := base32NoPad.EncodeToString(decoded)
	if encoded != value {
		return nil
	}
	return decoded[1 : len(decoded)-2]
}

func stringFromPublicPayload(payload []byte) string {
	raw := make([]byte, 1+len(payload)+2)
	raw[0] = 48
	copy(raw[1:], payload)
	checksum := crc16XModem(raw[:len(raw)-2])
	raw[len(raw)-2] = byte(checksum)
	raw[len(raw)-1] = byte(checksum >> 8)
	return base32NoPad.EncodeToString(raw)
}

func crc16XModem(data []byte) uint16 {
	var crc uint16
	for _, value := range data {
		crc ^= uint16(value) << 8
		for bit := 0; bit < 8; bit++ {
			if crc&0x8000 != 0 {
				crc = crc<<1 ^ 0x1021
			} else {
				crc <<= 1
			}
		}
	}
	return crc
}

func contains(values []string, value string) bool {
	for _, candidate := range values {
		if candidate == value {
			return true
		}
	}
	return false
}

func malformed(hash, stage, message string) Result {
	out := result("malformed", hash, message)
	out.Stage = stage
	return out
}

func unavailable(hash, stage string, status int, message string) Result {
	out := result("unavailable", hash, message)
	out.Stage = stage
	out.HTTPStatus = status
	return out
}
