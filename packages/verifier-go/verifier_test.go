package verifier

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type sharedCase struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Expected struct {
		TransactionHash string `json:"transactionHash"`
		Source          string `json:"source"`
		Destination     string `json:"destination"`
		AmountStroops   string `json:"amountStroops"`
		Asset           Asset  `json:"asset"`
	} `json:"expected"`
	TxStatus   int      `json:"txStatus"`
	Tx         any      `json:"tx"`
	OpsStatus  int      `json:"opsStatus"`
	Ops        any      `json:"ops"`
	Mismatches []string `json:"mismatches"`
	Offline    bool     `json:"offline"`
}

func TestSharedPaymentCases(t *testing.T) {
	fixturePath := filepath.Join("..", "verifier-python", "fixtures", "shared-payment-cases.json")
	data, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var cases []sharedCase
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}

	for _, fixture := range cases {
		t.Run(fixture.Name, func(t *testing.T) {
			amount, err := strconv.ParseInt(fixture.Expected.AmountStroops, 10, 64)
			if err != nil {
				t.Fatal(err)
			}
			expected := ExpectedPayment{
				TransactionHash: fixture.Expected.TransactionHash,
				Source:          fixture.Expected.Source,
				Destination:     fixture.Expected.Destination,
				AmountStroops:   amount,
				Asset:           fixture.Expected.Asset,
			}
			requests := 0
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.Method != http.MethodGet {
					t.Errorf("unexpected method %s", r.Method)
				}
				if fixture.Offline {
					http.Error(w, "offline", http.StatusServiceUnavailable)
					return
				}
				if r.URL.Path == "/transactions/"+strings.ToLower(expected.TransactionHash) {
					w.WriteHeader(fixture.TxStatus)
					_ = json.NewEncoder(w).Encode(fixture.Tx)
					return
				}
				if r.URL.Path == "/transactions/"+strings.ToLower(expected.TransactionHash)+"/operations" {
					if r.URL.Query().Get("limit") != "200" || r.URL.Query().Get("order") != "asc" {
						t.Errorf("unexpected operation query: %s", r.URL.RawQuery)
					}
					w.WriteHeader(fixture.OpsStatus)
					_ = json.NewEncoder(w).Encode(fixture.Ops)
					return
				}
				http.NotFound(w, r)
			})
			server := httptest.NewServer(handler)
			defer server.Close()

			result := newVerifier(server.URL, newHTTPClient(), time.Now).verify(context.Background(), expected)
			if result.Status != fixture.Status {
				t.Fatalf("status = %q, want %q; result: %#v", result.Status, fixture.Status, result)
			}
			if fixture.Status == "verified" {
				if result.Evidence == nil || result.Evidence.AmountStroops != fixture.Expected.AmountStroops ||
					result.Evidence.Asset != fixture.Expected.Asset {
					t.Fatalf("unexpected evidence: %#v", result.Evidence)
				}
				if requests != 2 {
					t.Fatalf("made %d requests, want 2", requests)
				}
			}
			if fixture.Status == "mismatched" && !equalStrings(result.Mismatches, fixture.Mismatches) {
				t.Fatalf("mismatches = %v, want %v", result.Mismatches, fixture.Mismatches)
			}
			if fixture.Status == "invalid_request" && requests != 0 {
				t.Fatalf("invalid request made %d Horizon requests", requests)
			}
		})
	}
}

func TestInvalidInputMakesNoRequest(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	expected := validFixtureExpected()
	expected.AmountStroops = 0
	result := newVerifier(server.URL, newHTTPClient(), time.Now).verify(context.Background(), expected)
	if result.Status != "invalid_request" || calls.Load() != 0 {
		t.Fatalf("result = %#v; calls = %d", result, calls.Load())
	}
}

func TestRedirectIsNotFollowed(t *testing.T) {
	var redirected atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		redirected.Add(1)
	}))
	defer target.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", target.URL)
		w.WriteHeader(http.StatusFound)
	}))
	defer origin.Close()

	result := newVerifier(origin.URL, newHTTPClient(), time.Now).verify(context.Background(), validFixtureExpected())
	if result.Status != "unavailable" || redirected.Load() != 0 {
		t.Fatalf("result = %#v; redirect requests = %d", result, redirected.Load())
	}
}

func TestWaitRetriesPendingAndStopsOnVerified(t *testing.T) {
	expected := validFixtureExpected()
	calls := 0
	result := waitForPayment(context.Background(), expected, WaitOptions{
		Timeout: 100 * time.Millisecond, PollInterval: time.Millisecond, MaxInterval: 4 * time.Millisecond,
	}, func(context.Context, ExpectedPayment) Result {
		calls++
		if calls < 3 {
			return result("not_found", expected.TransactionHash, "pending")
		}
		return Result{Status: "verified"}
	})
	if result.Status != "verified" || calls != 3 {
		t.Fatalf("result = %#v; calls = %d", result, calls)
	}
}

func TestWaitCancellationReturnsUnknownAndDoesNotContinue(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	calls := 0
	checkFinished := make(chan struct{})
	go func() {
		defer close(checkFinished)
		_ = waitForPayment(ctx, validFixtureExpected(), WaitOptions{
			Timeout: time.Second, PollInterval: 20 * time.Millisecond, MaxInterval: 40 * time.Millisecond,
		}, func(context.Context, ExpectedPayment) Result {
			calls++
			return result("not_found", validFixtureExpected().TransactionHash, "pending")
		})
	}()
	time.Sleep(5 * time.Millisecond)
	cancel()
	select {
	case <-checkFinished:
	case <-time.After(100 * time.Millisecond):
		t.Fatal("wait did not stop after cancellation")
	}
	if calls != 1 {
		t.Fatalf("verification called %d times after cancellation", calls)
	}
}

func TestWaitDeadlineIsUnknownNotFailed(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Millisecond)
	defer cancel()
	result := waitForPayment(ctx, validFixtureExpected(), WaitOptions{
		PollInterval: time.Second, MaxInterval: time.Second,
	}, func(context.Context, ExpectedPayment) Result {
		return result("not_found", validFixtureExpected().TransactionHash, "pending")
	})
	if result.Status != "unavailable" || !strings.Contains(strings.ToLower(result.Message), "unknown") {
		t.Fatalf("result = %#v", result)
	}
}

func validFixtureExpected() ExpectedPayment {
	return ExpectedPayment{
		TransactionHash: strings.Repeat("ab", 32),
		Source:          "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
		Destination:     "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
		AmountStroops:   125000000,
		Asset:           Asset{Type: "native", Code: "XLM"},
	}
}

func equalStrings(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i] != right[i] {
			return false
		}
	}
	return true
}
