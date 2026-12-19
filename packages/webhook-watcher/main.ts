import { fetchIncomingPayments } from "../../src/lib/stellar/incoming-payments";
import { checkTargetUrl, deliverWithRetry, fileStore, processOnce } from "./watch";

// Settings come from the environment only. The secret is never printed.
const account = process.env.FEYO_ACCOUNT ?? "";
const url = checkTargetUrl(process.env.FEYO_WEBHOOK_URL ?? "");
const secret = process.env.FEYO_WEBHOOK_SECRET ?? "";
const stateFile = process.env.FEYO_STATE_FILE ?? "feyo-watcher-state.json";
if (!account || !url || secret.length < 16) {
  console.error("Set FEYO_ACCOUNT, FEYO_WEBHOOK_URL (https, or http for localhost) and FEYO_WEBHOOK_SECRET (16+ characters).");
  process.exit(1);
}

const deliveryOptions = { url, secret };
const store = fileStore(stateFile);
async function pass() {
  const outcome = await processOnce({
    read: (cursor) => fetchIncomingPayments(account, { cursor }),
    store,
    send: (payment) => deliverWithRetry(payment, deliveryOptions),
  });
  if (outcome.delivered > 0) console.log(`Sent ${outcome.delivered} incoming payment message(s).`);
  if (outcome.error) console.error(outcome.error);
}
void pass();
setInterval(() => void pass(), 30_000);
console.log("Feyo webhook watcher started (Stellar Testnet, no real value).");
