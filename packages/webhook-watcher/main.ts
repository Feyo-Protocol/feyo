import { isValidStellarPublicKey } from "../../src/lib/stellar/address";
import { fetchIncomingPayments } from "../../src/lib/stellar/incoming-payments";
import {
  checkTargetUrl,
  createWatcherHealthServer,
  createWatcherHealthTracker,
  createWatcherRunner,
  deliverWithRetry,
  fileStore,
  resolveRuntimeHorizonUrl,
} from "./watch";

// Settings come from the environment only. The secret is never printed.
const account = (process.env.FEYO_ACCOUNT ?? "").trim();
const allowedHttpHosts = (process.env.FEYO_WEBHOOK_ALLOW_HTTP_HOST ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);
const url = checkTargetUrl(process.env.FEYO_WEBHOOK_URL ?? "", allowedHttpHosts);
const secret = process.env.FEYO_WEBHOOK_SECRET ?? "";
const stateFile = process.env.FEYO_STATE_FILE ?? "feyo-watcher-state.json";
const pollIntervalMs = Number(process.env.FEYO_POLL_INTERVAL_MS ?? 30_000);
const healthPort = Number(process.env.FEYO_HEALTH_PORT ?? 8788);
const healthHost = process.env.FEYO_HEALTH_HOST ?? "0.0.0.0";
const maxStaleMs = Number(process.env.FEYO_HEALTH_MAX_STALE_MS ?? Math.max(90_000, pollIntervalMs * 3));

if (!isValidStellarPublicKey(account) || !url || secret.length < 16) {
  console.error(
    "Set FEYO_ACCOUNT (Testnet G-address), FEYO_WEBHOOK_URL (https, or http for localhost / allowed local service) and FEYO_WEBHOOK_SECRET (16+ characters).",
  );
  process.exit(1);
}
if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 250) {
  console.error("FEYO_POLL_INTERVAL_MS must be an integer >= 250.");
  process.exit(1);
}
if (!Number.isSafeInteger(maxStaleMs) || maxStaleMs < 500) {
  console.error("FEYO_HEALTH_MAX_STALE_MS must be an integer >= 500.");
  process.exit(1);
}

let horizonUrl: string;
try {
  horizonUrl = resolveRuntimeHorizonUrl(process.env);
} catch (err) {
  console.error(err instanceof Error ? err.message : "Invalid Horizon configuration.");
  process.exit(1);
}

const deliveryOptions = { url, secret };
const store = fileStore(stateFile);
const health = createWatcherHealthTracker({ maxStaleMs });
const healthServer = createWatcherHealthServer(health);

const runner = createWatcherRunner({
  deps: {
    read: (cursor) => fetchIncomingPayments(account, { cursor, horizonUrl }),
    store,
    send: (payment) => deliverWithRetry(payment, deliveryOptions),
  },
  health,
  pollIntervalMs,
  onOutcome(outcome) {
    if (outcome.delivered > 0) console.log(`Sent ${outcome.delivered} incoming payment message(s).`);
    if (outcome.error) console.error(outcome.error);
  },
});

let shuttingDown = false;
async function shutdown(signalName: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Stopping Feyo webhook watcher cleanly (${signalName})...`);
  await runner.stop();
  await new Promise<void>((resolve) => healthServer.close(() => resolve()));
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

healthServer.listen(healthPort, healthHost, () => {
  console.log(`Feyo webhook watcher started (Stellar Testnet, no real value; health on :${healthPort}/health).`);
  runner.start();
});
