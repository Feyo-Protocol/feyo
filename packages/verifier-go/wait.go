package verifier

import (
	"context"
	"time"
)

const (
	defaultWaitTimeout  = 30 * time.Second
	defaultPollInterval = time.Second
	maxPollInterval     = 10 * time.Second
)

// WaitOptions bounds polling and exponential backoff. HTTP errors, including 429,
// use a longer delay than a not-found response.
type WaitOptions struct {
	Timeout      time.Duration
	PollInterval time.Duration
	MaxInterval  time.Duration
}

type paymentCheck func(context.Context, ExpectedPayment) Result

// WaitForPayment checks until evidence verifies the payment, the result is
// definitive, the context is cancelled, or the configured timeout expires.
// A timeout or cancellation is unavailable (unknown), never failed.
func WaitForPayment(ctx context.Context, expected ExpectedPayment, options WaitOptions) Result {
	if ctx == nil {
		return invalid(expected.TransactionHash)
	}
	options = normalizeWaitOptions(options)
	waitContext, cancel := context.WithTimeout(ctx, options.Timeout)
	defer cancel()

	result := waitForPayment(waitContext, expected, options, VerifyPayment)
	if waitContext.Err() != nil {
		message := "Payment outcome is unknown because verification was cancelled or timed out."
		return unavailable(expected.TransactionHash, "transaction", 0, message)
	}
	return result
}

func waitForPayment(ctx context.Context, expected ExpectedPayment, options WaitOptions, check paymentCheck) Result {
	delay := options.PollInterval
	for {
		if ctx.Err() != nil {
			return unavailable(expected.TransactionHash, "transaction", 0, "Payment outcome is unknown because verification was cancelled or timed out.")
		}
		result := check(ctx, expected)
		switch result.Status {
		case "verified", "failed", "mismatched", "invalid_request", "malformed":
			return result
		case "not_found":
			delay = options.PollInterval
		case "unavailable":
			delay = min(delay*2, options.MaxInterval)
		default:
			return result
		}

		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			return unavailable(expected.TransactionHash, "transaction", 0, "Payment outcome is unknown because verification was cancelled or timed out.")
		case <-timer.C:
		}
	}
}

func normalizeWaitOptions(options WaitOptions) WaitOptions {
	if options.Timeout <= 0 {
		options.Timeout = defaultWaitTimeout
	}
	if options.PollInterval <= 0 {
		options.PollInterval = defaultPollInterval
	}
	if options.MaxInterval < options.PollInterval {
		options.MaxInterval = maxPollInterval
	}
	if options.MaxInterval < options.PollInterval {
		options.MaxInterval = options.PollInterval
	}
	return options
}
