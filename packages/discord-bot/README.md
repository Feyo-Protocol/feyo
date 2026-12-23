# Feyo Discord interactions — draft

This self-hosted service checks Feyo Testnet receipts and creates payment
requests. It does not send payments, read channel messages, or hold wallet keys.

1. Create a Discord application and bot in the developer portal. Record the
   application ID and public key, and store the bot token privately.
2. Install the app in a test server with the applications.commands scope.
3. Set `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN` in the operator's
   environment; run `npm run discord:register` to register `/verify` and
   `/request`. Do not commit the token or paste it into issues.
4. Set `DISCORD_PUBLIC_KEY` to the app's hex public key and start
   `npm run discord:start`. Place the loopback server behind a trusted HTTPS
   reverse proxy and set the Discord interactions URL to its `/interactions`
   endpoint. The proxy must preserve the exact request body and signature
   headers.
5. Try a synthetic Testnet receipt and request in a private test server.

Every POST is signature checked against the raw body, with a five-minute
timestamp window and bounded in-process replay cache. Multiple process instances
need a shared replay store before production use. Interactions are acknowledged
before ledger checks and responses suppress mentions. Failures are not payment
evidence. Interaction tokens are used only to update Discord's fixed API and
are not logged. The command registration token is not used by the server.

This integration is a draft. Unit tests cover signatures, replays and the
deferred reply with a fake Discord. No Discord deployment, real token or live
ledger check has been performed.
