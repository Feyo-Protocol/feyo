import { fetchIncomingPayments } from "../../src/lib/stellar/incoming-payments";
import {
  checkTargetUrl,
  createWatcherHealthServer,
  createWatcherHealthTracker,
  createWatcherRunner,
  deliverWithRetry,
  resolveRuntimeHorizonUrl,
  type DeliveryOptions,
} from "./watch";
import { createSharedRateLimiter, loadAccounts } from "./settings";
import { fileStore } from "./store";

const USAGE = [
  "Usage:",
  "  npx tsx packages/webhook-watcher/main.ts",
  "  npx tsx packages/webhook-watcher/main.ts failed list [ACCOUNT]",
  "  npx tsx packages/webhook-watcher/main.ts failed replay ACCOUNT OPERATION_ID",
].join("\n");

async function main(): Promise<void> {
  const legacyAccount = process.env.FEYO_ACCOUNT;
  const allowedHttpHosts = (process.env.FEYO_WEBHOOK_ALLOW_HTTP_HOST ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const safeUrl = process.env.FEYO_WEBHOOK_URL
    ? checkTargetUrl(process.env.FEYO_WEBHOOK_URL, allowedHttpHosts)
    : null;
  const secret = process.env.FEYO_WEBHOOK_SECRET ?? "";
  const stateFile = process.env.FEYO_STATE_FILE ?? "feyo-watcher-state.json";
  if (!safeUrl || secret.length < 16) {
    console.error("Set FEYO_WEBHOOK_URL (https, or http for localhost or an allowed local service) and FEYO_WEBHOOK_SECRET (16+ characters).");
    process.exitCode = 1;
    return;
  }

  let accounts: string[];
  try {
    accounts = await loadAccounts(process.env.FEYO_ACCOUNTS_FILE, legacyAccount);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Could not read watcher account settings.");
    process.exitCode = 1;
    return;
  }

  const store = fileStore(stateFile, legacyAccount);
  const deliveryOptions: DeliveryOptions = { url: safeUrl, secret };
  const command = process.argv[2];
  if (command !== undefined) {
    if (command !== "failed") {
      console.error(USAGE);
      process.exitCode = 1;
      return;
    }
    await runFailedCommand(process.argv.slice(3), accounts, store, deliveryOptions);
    return;
  }

  const pollIntervalMs = Number(process.env.FEYO_POLL_INTERVAL_MS ?? 30_000);
  const maxStaleMs = Number(process.env.FEYO_HEALTH_MAX_STALE_MS ?? Math.max(90_000, pollIntervalMs * 3));
  const healthPort = Number(process.env.FEYO_HEALTH_PORT ?? 8788);
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 250) {
    throw new Error("FEYO_POLL_INTERVAL_MS must be an integer >= 250.");
  }
  if (!Number.isSafeInteger(maxStaleMs) || maxStaleMs < 500) {
    throw new Error("FEYO_HEALTH_MAX_STALE_MS must be an integer >= 500.");
  }
  if (!Number.isSafeInteger(healthPort) || healthPort < 1 || healthPort > 65_535) {
    throw new Error("FEYO_HEALTH_PORT must be a port number.");
  }
  const horizonUrl = resolveRuntimeHorizonUrl(process.env);

  const limitRequest = createSharedRateLimiter({ minimumIntervalMs: 250 });
  const health = createWatcherHealthTracker({ maxStaleMs });
  const healthServer = createWatcherHealthServer(health);
  const runner = createWatcherRunner({
    deps: {
      accounts,
      read: (account, cursor) =>
        limitRequest(() => fetchIncomingPayments(account, { cursor, horizonUrl })),
      store,
      send: (payment) => deliverWithRetry(payment, deliveryOptions),
    },
    health,
    pollIntervalMs,
    onOutcomes(outcomes) {
      for (const { account, outcome } of outcomes) {
        if (outcome.delivered > 0) console.log(`Delivered ${outcome.delivered} incoming payment message(s) for ${account}.`);
        if (outcome.failed > 0) console.error(`${outcome.failed} message(s) for ${account} were saved for replay; run "failed list" to inspect them.`);
        if (outcome.error) console.error(`Watcher error for ${account}: ${outcome.error}`);
      }
    },
  });

  let shuttingDown = false;
  const shutdown = async (signalName: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Stopping Feyo webhook watcher cleanly (${signalName})...`);
    await runner.stop();
    healthServer.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await new Promise<void>((resolve, reject) => {
    healthServer.once("error", reject);
    // The Docker image sets 0.0.0.0; outside a container the health check stays on this machine.
    healthServer.listen(healthPort, process.env.FEYO_HEALTH_HOST ?? "127.0.0.1", resolve);
  });
  console.log(`Feyo webhook watcher started (Stellar Testnet, no real value; health on :${healthPort}/health).`);
  runner.start();
}

async function runFailedCommand(
  args: string[],
  accounts: string[],
  store: ReturnType<typeof fileStore>,
  deliveryOptions: DeliveryOptions,
): Promise<void> {
  if (args[0] === "list" && args.length <= 2) {
    const account = args[1];
    if (account && !accounts.includes(account)) {
      console.error("The requested account is not in the account settings.");
      process.exitCode = 1;
      return;
    }
    const failed = await store.listFailed(account);
    if (failed.length === 0) {
      console.log("No failed messages are queued.");
      return;
    }
    for (const item of failed) {
      console.log(`${item.account} operation ${item.payment.operationId} · ${item.attempts} attempts · failed ${item.failedAt}`);
    }
    return;
  }

  if (args[0] === "replay" && args.length === 3) {
    const [account, operationId] = args.slice(1);
    if (!accounts.includes(account) || !/^[0-9]{1,20}$/.test(operationId)) {
      console.error("Replay requires a configured account and a numeric operation ID.");
      process.exitCode = 1;
      return;
    }
    const item = (await store.listFailed(account)).find((candidate) => candidate.payment.operationId === operationId);
    if (!item) {
      console.error("That failed message is not in the queue.");
      process.exitCode = 1;
      return;
    }
    const accepted = await deliverWithRetry(item.payment, deliveryOptions);
    if (!accepted) {
      console.error("Replay was not accepted; the original message remains queued.");
      process.exitCode = 1;
      return;
    }
    await store.removeFailed(account, operationId);
    console.log(`Replayed operation ${operationId} for ${account}; the receiver accepted the same message ID with a fresh signature.`);
    return;
  }

  console.error(USAGE);
  process.exitCode = 1;
}

void main().catch((error: unknown) => {
  console.error("Watcher startup failed:", error instanceof Error ? error.message : "unknown error");
  process.exitCode = 1;
});
