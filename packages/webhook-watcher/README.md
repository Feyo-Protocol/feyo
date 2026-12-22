# Feyo webhook watcher

A small program you run next to your app. It watches one or more **Stellar
Testnet accounts** and sends a signed message for each new incoming payment.
"Stellar Testnet, no real value." A message means "incoming payment seen",
never "invoice paid": confirm a payment with the verifier before treating an
order as paid.

## Run one account (legacy configuration)

```bash
export FEYO_ACCOUNT=G...                      # the account to watch
export FEYO_WEBHOOK_URL=https://shop.example/hooks/feyo   # http is allowed only for localhost
export FEYO_WEBHOOK_SECRET=...                # 16+ characters, shared with your receiver, never logged
export FEYO_STATE_FILE=./feyo-watcher-state.json
npx tsx packages/webhook-watcher/main.ts
```

`FEYO_ACCOUNT` remains supported, and the original
`{"lastOperationId":"..."}` state file is migrated without losing its saved
position. When moving that state file to multi-account settings, keep
`FEYO_ACCOUNT` set for the first run and include that address in the settings
file; the watcher requires it to associate the legacy cursor.

## Run multiple accounts

Create a local settings file with account public addresses only:

```json
{
  "accounts": [
    "G...",
    "G..."
  ]
}
```

```bash
export FEYO_ACCOUNTS_FILE=./feyo-watcher-accounts.json
export FEYO_WEBHOOK_URL=https://shop.example/hooks/feyo
export FEYO_WEBHOOK_SECRET=...                # 16+ characters; never put this in the settings file
export FEYO_STATE_FILE=./feyo-watcher-state.json
npx tsx packages/webhook-watcher/main.ts
```

Each configured account has an independent operation position and failed
message queue in one state file. A single shared limiter spaces Horizon reads
across every account, and the watcher skips overlapping polling passes. A
failure or state error for one account does not stop the others.
Run one watcher process per state file; state updates are serialized within
that process, not across multiple processes.

The first pass for each account records the current newest operation and does
not announce historical payments. For later catch-up, a saved position is not
advanced if pagination is incomplete.

## The message

`POST` with a JSON body (`event`, `operationId`, `transactionHash`, `from`, `to`, `amount`, `asset`, `createdAt`) and two headers:

- `X-Feyo-Timestamp`: Unix seconds.
- `X-Feyo-Signature`: `sha256=` plus the hex HMAC-SHA256 of `<timestamp>.<body>` with your secret.

A failing receiver is retried 5 times, waiting 1, 2, 4, 8 and 16 seconds. Once
the retry limit is reached, the original message is stored in the failed
queue; it no longer blocks later payments or other accounts.

State updates use a mode-0600 temporary file, fsync and atomic rename. After a
receiver accepts a message, the position advances. If the receiver does not
accept it after retries, the message and new position are saved together before
the watcher continues. If a crash happens after delivery but before the saved
position is replaced, the same operation ID may be delivered again; receivers
must deduplicate it.

List and replay failed messages with:

```bash
npx tsx packages/webhook-watcher/main.ts failed list
npx tsx packages/webhook-watcher/main.ts failed list G...
npx tsx packages/webhook-watcher/main.ts failed replay G... OPERATION_ID
```

Replay uses the same operation ID and payload with a new timestamp and HMAC
signature. The queue entry is removed only after the receiver accepts the
replay. A receiver must ignore an operation ID it has already handled.

## Receiving

`example-receiver.ts` shows a receiver. It refuses a wrong signature and a timestamp more than 5 minutes old. A message may arrive twice, so **ignore an `operationId` you already handled**.
