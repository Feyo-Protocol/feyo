# Feyo verify server

A small service you run yourself so any language can check a **Stellar Testnet** payment with one HTTP request. It uses the same verifier as the Feyo app, reads only the public Testnet Horizon, and never signs, submits, stores or logs requests. "Stellar Testnet, no real value."

## Run

```bash
docker build -f packages/verify-server/Dockerfile -t feyo-verify-server .
docker run --rm -p 8787:8787 feyo-verify-server
```

## Check a payment

```bash
curl -s -X POST http://127.0.0.1:8787/v1/verify \
  -H 'Content-Type: application/json' \
  -d '{"transactionHash":"<64 hex characters>","source":"G...","destination":"G...","amount":"12.5","asset":{"type":"native"}}'
```

`amount` must be text, never a number. Unknown fields, bodies over 4 KB and more than 30 requests a minute per client are refused. `GET /v1/health` answers the container health check. The full contract is in [`openapi.json`](./openapi.json).

## Answers

| HTTP | `status` | Meaning |
| --- | --- | --- |
| 200 | `verified` | The ledger shows this exact payment. The only success. |
| 404 | `not_found` | No such transaction on Testnet. Not proof of payment. |
| 409 | `failed` | The transaction exists but failed. |
| 409 | `mismatched` | The transaction exists but is not this payment (`mismatches` lists what differs). |
| 400 | `invalid_request` | The request was invalid; nothing was checked. |
| 503 | `unavailable` | Could not check. Not proof that nothing was paid. |
| 502 | `malformed` | Horizon sent unreadable evidence. Not verified. |

## Check many payments at once

```bash
curl -s -X POST http://127.0.0.1:8787/v1/verify/batch \
  -H 'Content-Type: application/json' \
  -d '{"payments":[{"transactionHash":"<64 hex characters>","source":"G...","destination":"G...","amount":"12.5","asset":{"type":"native"}}]}'
```

Up to 50 payments per request. Results come back in input order, one per payment; a 200 only means the batch was processed, so read each result's own `status`. Items are checked a few at a time under a total time limit: unfinished items are `could_not_check`, the same transaction twice is `duplicate`, and one bad item never fails the others. A batch counts once per item against the rate limit, and batch bodies over 64 KB are refused.

## Metrics

Off by default. Start with `FEYO_METRICS=1` to serve Prometheus text at `GET /metrics`: request counts by route and status, result counts by status, Horizon error counts, and a request duration histogram. Labels never contain addresses, hashes or amounts.
