# Feyo Telegram bot

A read-only bot that answers with what the **Stellar Testnet** ledger shows. Every answer says "Stellar Testnet, no real value." It never sends payments, holds keys or stores messages or addresses.

## Commands

- `/start`, `/help`: what the bot does.
- `/verify <receipt link>`: checks a Feyo receipt link with the same verifier the app uses. A changed link is never reported as verified.
- `/balance <address>`: Testnet balances of a public address.

"Could not check" and "not found" never mean "paid".

## Set up

1. In Telegram, talk to [@BotFather](https://t.me/BotFather), send `/newbot` and keep the token it gives you secret.
2. Export it: `export TELEGRAM_BOT_TOKEN=...` (never commit it or paste it into a chat).
3. Run it from a checkout with Node 22: `npx tsx packages/telegram-bot/main.ts` (or compile it with `tsc` first).

The bot uses long polling and Node's built-in `fetch`; no new dependency is needed. Each chat may run 10 checks a minute and each check has a 10 second limit.

## Privacy

- The bot keeps only chat ids and timestamps in memory for the rate limit. It stores no messages and no addresses and logs none.
- If a message looks like a secret key or recovery phrase, the bot does not process it and tells the sender to treat it as compromised. Never send one on purpose.
- Telegram itself sees the messages you send to the bot.
