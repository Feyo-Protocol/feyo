import { handleMessage, type BotDeps } from "./bot";

export interface RunBotOptions {
  token: string;
  deps: BotDeps;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  apiBase?: string;
  sleep?: (ms: number) => Promise<void>;
}

interface TelegramUpdate {
  update_id: number;
  message?: { chat?: { id?: number }; text?: string };
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Long polling. The offset moves past an update before it is answered, so an outage while
 * answering can never produce the same answer twice. The token is only used to build request
 * URLs and is never logged; failures are retried with a growing pause.
 */
export async function runBot(options: RunBotOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? defaultSleep;
  const base = `${options.apiBase ?? "https://api.telegram.org"}/bot${options.token}`;
  const call = async (method: string, body: unknown): Promise<unknown> => {
    const response = await fetchImpl(`${base}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(35_000)]),
    });
    if (!response.ok) throw new Error(`Telegram answered HTTP ${response.status}`);
    return response.json();
  };

  options.deps.watches?.setNotifier(async (chatId, payment) => {
    const asset = payment.asset.type === "native"
      ? "XLM"
      : `${payment.asset.code} (issuer ${payment.asset.issuer})`;
    await call("sendMessage", {
      chat_id: chatId,
      text: `INCOMING PAYMENT SEEN: ${payment.amount} ${asset} from ${payment.from}. Operation ${payment.operationId}. This is a read-only Testnet ledger observation, not verified payment evidence.\n\nStellar Testnet, no real value.`,
    });
  });

  let offset = 0;
  let failures = 0;
  while (!options.signal.aborted) {
    try {
      const payload = (await call("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] })) as { result?: TelegramUpdate[] };
      if (!Array.isArray(payload.result)) throw new Error("Unreadable Telegram response");
      failures = 0;
      for (const update of payload.result ?? []) {
        if (!Number.isSafeInteger(update.update_id) || update.update_id < offset) continue;
        offset = Math.max(offset, update.update_id + 1);
        const chatId = update.message?.chat?.id;
        const text = update.message?.text;
        if (!Number.isSafeInteger(chatId) || (chatId ?? 0) <= 0 || typeof text !== "string") continue;
        try {
          const answer = await handleMessage(text, chatId!, options.deps);
          await call("sendMessage", { chat_id: chatId, text: answer });
        } catch {
          // The update is already consumed: a failed answer is dropped, never repeated.
        }
      }
    } catch {
      if (options.signal.aborted) return;
      failures += 1;
      await sleep(Math.min(30_000, 1_000 * 2 ** failures));
    }
  }
}
