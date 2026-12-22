# Feyo Telegram bot

A read-only bot that answers with what the **Stellar Testnet** ledger shows. Every answer says "Stellar Testnet, no real value." It never sends payments, holds keys or stores messages or addresses.

## Commands

- `/start`, `/help`: what the bot does.
- `/verify <receipt link>`: checks a Feyo receipt link with the same verifier the app uses. A changed link is never reported as verified.
- `/balance <address>`: Testnet balances of a public address.
- `/watch <address>`: announce each new incoming Testnet payment as `incoming payment seen`. Payments from before watching began are excluded.
- `/unwatch [address]`: stop watching one address or every address in this chat.
- `/request <address> <amount> [XLM | CODE:ISSUER | CODE ISSUER]`: create a Feyo Testnet payment-request link. Asset defaults to native XLM.

"Could not check" and "not found" never mean "paid".

## Set up

1. In Telegram, talk to [@BotFather](https://t.me/BotFather), send `/newbot` and keep the token it gives you secret.
2. Export it: `export TELEGRAM_BOT_TOKEN=...` (never commit it or paste it into a chat).
3. Run it from a checkout with Node 22: `npm ci && npm run telegram:start` (uses the locked compiler; no unpinned runner).

The real-chat check remains explicitly deferred by the maintainer; fake-server tests do not establish Telegram deployment.

The bot uses long polling and Node's built-in `fetch`; no new dependency is needed. Each chat may run 10 checks a minute and each check has a 10 second limit.

## Privacy

- The bot keeps chat ids and timestamps in memory for rate limits. Active address watches and per-chat dedupe state are also memory-only; there is no database and alerts stop on bot restart. It stores no messages or secrets and logs none.
- Watch limits are 5 addresses per chat and 50 addresses in total. Chats watching the same address share one Horizon reader.
- If a message looks like a secret key or recovery phrase, the bot does not process it and tells the sender to treat it as compromised. Never send one on purpose.
- Telegram itself sees the messages you send to the bot.

The poller advances its in-memory offset before answering: ambiguous send failures may drop an answer rather than duplicate it. Ask again after an outage. Restarts do not promise durable message delivery. The bot is a read-only checker, never an invoice system.
