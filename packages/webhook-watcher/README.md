# Feyo webhook watcher

A small program you run next to your app. It watches **one Stellar Testnet account** and sends a signed message for each new incoming payment. "Stellar Testnet, no real value." A message means "incoming payment seen", never "invoice paid": confirm a payment with the verifier before treating an order as paid.

## Run with Docker Compose (recommended)

Start the verify server (`:8787`), webhook watcher (`:8788`), and example receiver (`:8789`) together with one command from the repository root:

```bash
FEYO_ACCOUNT=G... FEYO_WEBHOOK_SECRET="replace-with-16-plus-random-chars" docker compose up --build
```

- All three containers run as the non-root `node` user.
- Secrets are read from your environment only and are never baked into images, `docker-compose.yml`, or logs.
- The watcher saves its last delivered `operationId` to the `watcher_state` Docker volume (`/data/feyo-watcher-state.json`) so restarting does not lose or repeat payments.
- `GET http://127.0.0.1:8788/health` returns `200` only after a recent successful Testnet Horizon read, and returns `503` when the ledger cannot be read or becomes stale.
- Normal use stays pinned to the fixed public Testnet Horizon (`FEYO_TEST_HORIZON_URL` is rejected unless `FEYO_TEST_MODE=1` and pointing to localhost or a local test container).

## Run locally with Node 22

```bash
export FEYO_ACCOUNT=G...                      # the account to watch
export FEYO_WEBHOOK_URL=https://shop.example/hooks/feyo   # http is allowed only for localhost
export FEYO_WEBHOOK_SECRET=...                # 16+ characters, shared with your receiver, never logged
export FEYO_STATE_FILE=./feyo-watcher-state.json
npx tsc -p packages/webhook-watcher/tsconfig.json
node packages/webhook-watcher/dist/packages/webhook-watcher/main.js
```

The first run only records where "now" is, so old payments are not announced. After that the last delivered operation id is saved in the state file **after** each successful delivery, and `SIGTERM`/`SIGINT` waits for any in-flight pass to finish saving before exit.

## The message

`POST` with a JSON body (`event`, `operationId`, `transactionHash`, `from`, `to`, `amount`, `asset`, `createdAt`) and two headers:

- `X-Feyo-Timestamp`: Unix seconds.
- `X-Feyo-Signature`: `sha256=` plus the hex HMAC-SHA256 of `<timestamp>.<body>` with your secret.

A failing receiver is retried 5 times, waiting 1, 2, 4, 8 and 16 seconds, and the pass tries again later.

## Receiving

`example-receiver.ts` (`receiver-main.ts` in Docker) shows a receiver. It refuses a wrong signature and a timestamp more than 5 minutes old. A message may arrive twice, so **ignore an `operationId` you already handled**.
