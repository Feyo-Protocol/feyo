import { createBotDeps } from "./bot";
import { runBot } from "./poller";

// The token is read from the environment only and is never printed.
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error("Set TELEGRAM_BOT_TOKEN to the token BotFather gave you.");
  process.exit(1);
}

const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());

const appOrigin = process.env.FEYO_APP_URL ?? process.env.NEXT_PUBLIC_SITE_URL;

console.log("Feyo Testnet bot started (Stellar Testnet, no real value).");
runBot({ token, deps: createBotDeps({ appOrigin }), signal: controller.signal }).catch(() => {
  console.error("The bot stopped unexpectedly.");
  process.exit(1);
});
