# Feyo Telegram bot

A read-only bot that answers with what the **Stellar Testnet** ledger shows. Every answer says "Stellar Testnet, no real value." It never sends payments, holds keys or persists messages or addresses to disk.

## Commands

- `/start`, `/help`: what the bot does.
- `/verify <receipt link>`: checks a Feyo receipt link with the same verifier the app uses. A changed link is never reported as verified.
- `/balance <address>`: Testnet balances of a public address.
- `/watch <address>`: watches a Testnet G-address in memory and sends an `"Incoming payment seen"` alert when a new incoming payment appears. Payments from before `/watch` are never announced. Two chats watching the same address share one Horizon reader.
- `/unwatch <address|all>`: stops incoming payment alerts for one address or all addresses in this chat.
- `/request <address> <amount> [XLM | CODE:ISSUER]`: builds a Feyo Testnet payment request link using the same `request.ts` format as the web app (native XLM v1 or issued asset v2).

"Could not check", "not found" and "incoming payment seen" never mean "paid".

## Set up

1. In Telegram, talk to [@BotFather](https://t.me/BotFather), send `/newbot` and keep the token it gives you secret.
2. Export it: `export TELEGRAM_BOT_TOKEN=...` (never commit it or paste it into a chat). Optionally set `export FEYO_APP_URL=https://...` for `/request` links (defaults to `http://localhost:3000`).
3. Run it from a checkout with Node 22: `npm ci && npm run telegram:start` (uses the locked compiler; no unpinned runner).

The real-chat check remains explicitly deferred by the maintainer; fake-server tests do not establish Telegram deployment.

The bot uses long polling and Node's built-in `fetch`; no new dependency is needed. Each chat may run 10 checks a minute, watch up to 5 addresses (50 unique addresses total across the bot), and each check has a 10 second limit. On Horizon errors or HTTP 429 rate limits, the watcher backs off with growing delays.

## Privacy

- The bot keeps only chat ids, rate-limit timestamps and active `/watch` addresses in memory. It writes nothing to disk, stops all alerts if restarted, and logs no messages or addresses.
- If a message looks like a secret key or recovery phrase, the bot does not process it and tells the sender to treat it as compromised. Never send one on purpose.
- Telegram itself sees the messages you send to the bot.

The poller advances its in-memory offset before answering: ambiguous send failures may drop an answer rather than duplicate it. Ask again after an outage. Restarts do not promise durable message delivery. The bot is a read-only checker, never an invoice system.
