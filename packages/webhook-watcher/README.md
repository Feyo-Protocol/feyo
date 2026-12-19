# Feyo webhook watcher

A small program you run next to your app. It watches **one Stellar Testnet account** and sends a signed message for each new incoming payment. "Stellar Testnet, no real value." A message means "incoming payment seen", never "invoice paid": confirm a payment with the verifier before treating an order as paid.

## Run

```bash
export FEYO_ACCOUNT=G...                      # the account to watch
export FEYO_WEBHOOK_URL=https://shop.example/hooks/feyo   # http is allowed only for localhost
export FEYO_WEBHOOK_SECRET=...                # 16+ characters, shared with your receiver, never logged
export FEYO_STATE_FILE=./feyo-watcher-state.json
npx tsx packages/webhook-watcher/main.ts
```

The first run only records where "now" is, so old payments are not announced. After that the last delivered operation id is saved in the state file **after** each successful delivery, so a restart continues where it stopped.

## The message

`POST` with a JSON body (`event`, `operationId`, `transactionHash`, `from`, `to`, `amount`, `asset`, `createdAt`) and two headers:

- `X-Feyo-Timestamp`: Unix seconds.
- `X-Feyo-Signature`: `sha256=` plus the hex HMAC-SHA256 of `<timestamp>.<body>` with your secret.

A failing receiver is retried 5 times, waiting 1, 2, 4, 8 and 16 seconds, and the pass tries again later.

## Receiving

`example-receiver.ts` shows a receiver. It refuses a wrong signature and a timestamp more than 5 minutes old. A message may arrive twice, so **ignore an `operationId` you already handled**.
