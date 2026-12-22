# Go Testnet payment verifier

This standard-library-only package checks one exact Stellar Testnet classic
payment against the fixed public Testnet Horizon endpoint. It never signs,
submits, or uses Mainnet.

```go
package main

import (
	"context"
	"fmt"
	"time"

	"github.com/Feyo-Protocol/feyo/packages/verifier-go"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	result := verifier.WaitForPayment(ctx, verifier.ExpectedPayment{
		TransactionHash: "abababababababababababababababababababababababababababababababab",
		Source:          "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
		Destination:     "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ",
		AmountStroops:   125000000,
		Asset:           verifier.Asset{Type: "native", Code: "XLM"},
	}, verifier.WaitOptions{Timeout: 25 * time.Second})
	fmt.Println(result.Status)
}
```

Use whole positive stroops (`int64`), never floating-point amounts. An issued
asset must include its exact code and issuer. Only `verified` includes a
matching operation from a successful transaction. `not_found` may mean that
Horizon has not indexed the transaction yet; a wait timeout or cancelled
context returns `unavailable` with an unknown outcome, not `failed`.

The client uses HTTPS against `https://horizon-testnet.stellar.org`, does not
follow redirects, bounds response bodies and request time, and respects Go
contexts. The verifier is read-only and does not prove that an external order
was fulfilled.

Run the shared offline fixtures and safety checks from this directory:

```sh
go test -race ./...
go vet ./...
```
