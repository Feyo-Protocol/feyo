import { parseReceiptFragment } from "../../src/lib/payments/receipt-link";
import { createTestnetPaymentRequest, paymentRequestFragment } from "../../src/lib/payments/request";
import type { Result } from "../../src/lib/result";
import {
  fetchTestnetAccountBalances,
  type StellarBalanceError,
  type TestnetAccountBalances,
} from "../../src/lib/stellar/account-balances";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";
import {
  fetchIncomingPayments,
  type IncomingPayment,
  type IncomingPaymentPage,
  type IncomingPaymentsError,
} from "../../src/lib/stellar/incoming-payments";
import {
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
  type TestnetPaymentVerificationResult,
} from "../../src/lib/stellar/payment-verification";
import { createPaymentWatcher, type PaymentWatcher } from "../../src/lib/stellar/payment-watcher";

/**
 * Read-only Telegram bot logic. It answers with what the Stellar Testnet ledger shows and never
 * signs, submits or stores anything. Transport lives in `poller.ts`.
 */

/** Added to every answer so nobody mistakes a Testnet result for real money. */
export const TESTNET_NOTICE = "Stellar Testnet, no real value.";

const CHECKS_PER_WINDOW = 10;
const WINDOW_MS = 60_000;

export interface ChatLimiter {
  /** True when this chat may run another check. Only chat ids and timestamps are kept. */
  allow(chatId: number): boolean;
}

export function createChatLimiter(now: () => number = Date.now, max = CHECKS_PER_WINDOW, windowMs = WINDOW_MS): ChatLimiter {
  const seen = new Map<number, number[]>();
  return {
    allow(chatId) {
      const t = now();
      for (const [id, times] of seen) if (times.every(at => t - at >= windowMs)) seen.delete(id);
      const recent = (seen.get(chatId) ?? []).filter((at) => t - at < windowMs);
      if (recent.length >= max) {
        seen.set(chatId, recent);
        return false;
      }
      recent.push(t);
      seen.set(chatId, recent);
      return true;
    },
  };
}

export interface BotDeps {
  verify(expected: ExpectedTestnetPayment): Promise<TestnetPaymentVerificationResult>;
  readBalances(address: string): Promise<Result<TestnetAccountBalances, StellarBalanceError>>;
  limiter: ChatLimiter;
  watches?: WatchManager;
}

export interface WatchManager {
  watch(chatId: number, address: string): Promise<{ ok: true } | { ok: false; message: string }>;
  unwatch(chatId: number, address?: string): string;
  setNotifier(notifier: (chatId: number, payment: IncomingPayment) => void | Promise<void>): void;
}

export const WATCHES_PER_CHAT = 5;
export const TOTAL_WATCHES = 50;

interface WatchSubscription {
  checkpoint?: string;
  delivered: Set<string>;
}

interface SharedWatch {
  watcher: PaymentWatcher;
  chats: Map<number, WatchSubscription>;
}

export interface WatchManagerOptions {
  read(address: string, cursor?: string): Promise<Result<IncomingPaymentPage, IncomingPaymentsError>>;
  schedule?: (callback: () => void, delayMs: number) => unknown;
  cancel?: (handle: unknown) => void;
  intervalMs?: number;
  maxIntervalMs?: number;
}

/** Memory-only address subscriptions with a single shared Horizon reader per address. */
export function createWatchManager(options: WatchManagerOptions): WatchManager {
  const shared = new Map<string, SharedWatch>();
  const byChat = new Map<number, Set<string>>();
  let notifier: ((chatId: number, payment: IncomingPayment) => void | Promise<void>) | undefined;

  const latestCheckpoint = (page: IncomingPaymentPage): string | undefined =>
    page.payments.reduce<string | undefined>((latest, payment) => {
      if (latest === undefined || BigInt(payment.operationId) > BigInt(latest)) return payment.operationId;
      return latest;
    }, undefined);

  const stopIfEmpty = (address: string, item: SharedWatch) => {
    if (item.chats.size !== 0) return;
    item.watcher.stop();
    shared.delete(address);
  };

  return {
    setNotifier(next) { notifier = next; },
    async watch(chatId, address) {
      const existing = byChat.get(chatId);
      if (existing?.has(address)) return { ok: true };
      if ((existing?.size ?? 0) >= WATCHES_PER_CHAT) return { ok: false, message: `You can watch at most ${WATCHES_PER_CHAT} addresses. Use /unwatch first.` };
      if (shared.size >= TOTAL_WATCHES && !shared.has(address)) return { ok: false, message: `This bot has reached its ${TOTAL_WATCHES}-address watch limit. Try again later.` };

      let item = shared.get(address);
      let checkpoint: string | undefined;
      if (item) {
        const baseline = await options.read(address);
        if (!baseline.ok) return { ok: false, message: "Could not establish the watch baseline; try again later. No incoming payments were announced for this address." };
        checkpoint = latestCheckpoint(baseline.value);
      } else {
        item = { chats: new Map(), watcher: undefined as unknown as PaymentWatcher };
        item.watcher = createPaymentWatcher({
          read: (cursor) => options.read(address, cursor),
          onNewPayments: (payments) => {
            for (const [subChatId, subscription] of item!.chats) {
              for (const payment of payments) {
                if (subscription.delivered.has(payment.operationId)) continue;
                if (subscription.checkpoint !== undefined && BigInt(payment.operationId) <= BigInt(subscription.checkpoint)) continue;
                subscription.delivered.add(payment.operationId);
                if (subscription.delivered.size > 2000) {
                  const oldest = subscription.delivered.values().next().value;
                  if (typeof oldest === "string") subscription.delivered.delete(oldest);
                }
                subscription.checkpoint = subscription.checkpoint === undefined || BigInt(payment.operationId) > BigInt(subscription.checkpoint)
                  ? payment.operationId : subscription.checkpoint;
                if (notifier) void Promise.resolve(notifier(subChatId, payment)).catch(() => undefined);
              }
            }
          },
          schedule: options.schedule,
          cancel: options.cancel,
          intervalMs: options.intervalMs,
          maxIntervalMs: options.maxIntervalMs,
        });
        shared.set(address, item);
      }

      item.chats.set(chatId, { checkpoint, delivered: new Set() });
      const chats = byChat.get(chatId) ?? new Set<string>();
      chats.add(address);
      byChat.set(chatId, chats);
      if (item.chats.size === 1) item.watcher.start();
      return { ok: true };
    },
    unwatch(chatId, address) {
      const chats = byChat.get(chatId);
      if (!chats || chats.size === 0) return reply("You are not watching any addresses.");
      if (address) {
        if (!chats.has(address)) return reply("You are not watching that address.");
        chats.delete(address);
        const item = shared.get(address);
        if (item) { item.chats.delete(chatId); stopIfEmpty(address, item); }
        if (chats.size === 0) byChat.delete(chatId);
        return reply("Stopped watching that address.");
      }
      for (const watched of chats) {
        const item = shared.get(watched);
        if (item) { item.chats.delete(chatId); stopIfEmpty(watched, item); }
      }
      byChat.delete(chatId);
      return reply("Stopped watching all addresses. Alerts stop if the bot restarts.");
    },
  };
}

/** Real dependencies: the shared verifier with a per-check time limit, and the balance reader. */
export function createBotDeps(options: { fetchImpl?: typeof fetch; timeoutMs?: number; limiter?: ChatLimiter; schedule?: (callback: () => void, delayMs: number) => unknown; cancel?: (handle: unknown) => void } = {}): BotDeps {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const readIncoming = (address: string, cursor?: string) => fetchIncomingPayments(address, { fetchImpl: options.fetchImpl, timeoutMs, cursor, limit: 20 });
  return {
    verify: (expected) => verifyTestnetPaymentWithTimeout(expected, { timeoutMs }),
    readBalances: (address) => fetchTestnetAccountBalances(address, { fetchImpl: options.fetchImpl, timeoutMs }),
    limiter: options.limiter ?? createChatLimiter(),
    watches: createWatchManager({ read: readIncoming, schedule: options.schedule, cancel: options.cancel }),
  };
}

/** True for text that looks like a secret key or a recovery phrase. Never processed or logged. */
export function looksLikeSecret(text: string): boolean {
  if (/\bS[A-Z2-7]{55}\b/.test(text)) return true;
  const words = text.replace(/^\s*\/[a-z]+(?:@\w+)?\s+/i, "").trim().split(/\s+/);
  return (words.length === 12 || words.length === 24) && words.every((word) => /^[a-z]{3,8}$/.test(word));
}

const reply = (...lines: string[]) => [...lines, "", TESTNET_NOTICE].join("\n");

export const HELP = reply(
  "Feyo Testnet bot (read-only).",
  "/verify <receipt link> - check a Feyo receipt link against the Testnet ledger",
  "/balance <address> - show the Testnet balances of an account",
  "/watch <address> - announce each new incoming Testnet payment",
  "/unwatch [address] - stop one watch or every watch in this chat",
  "/request <address> <amount> [XLM | CODE:ISSUER | CODE ISSUER] - create a Feyo Testnet payment-request link",
  "Never send a secret key or recovery phrase. Watches are memory-only and stop on bot restart.",
);

/** Each verifier status has its own answer. Only `verified` may say "VERIFIED". */
export function describeVerification(result: TestnetPaymentVerificationResult): string {
  switch (result.status) {
    case "verified":
      return reply(`VERIFIED: the Testnet ledger shows this exact payment (ledger ${result.evidence.ledger}).`);
    case "not_found":
      return reply("NOT FOUND: Testnet has no such transaction. This is not proof of payment; it may be pending or fake.");
    case "failed":
      return reply("FAILED: the transaction exists but failed on the ledger. No payment happened.");
    case "mismatched":
      return reply(`DOES NOT MATCH: the transaction differs from this link in: ${result.mismatches.join(", ")}. Not verified.`);
    case "invalid_request":
      return reply("NOT CHECKED: the receipt link has invalid details. Not verified.");
    case "unavailable":
      return reply("COULD NOT CHECK: Testnet could not be reached in time. This does not mean paid or unpaid. Try again later.");
    case "malformed":
      return reply("COULD NOT CHECK: Testnet returned an unreadable answer. Not verified.");
  }
}

function describeBalances(balances: TestnetAccountBalances): string {
  const lines = balances.balances.map((b) => (b.kind === "native" ? `XLM: ${b.balance}` : `${b.code} (issuer ${b.issuer}): ${b.balance}`));
  return reply("Testnet balances:", ...(lines.length ? lines : ["No balances."]));
}

function parseRequestArgument(argument: string): { ok: true; destination: string; amount: string; asset: "XLM" | { code: string; issuer: string } } | { ok: false; message: string } {
  const tokens = argument.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return { ok: false, message: "Usage: /request <address> <amount> [XLM | CODE:ISSUER | CODE ISSUER]." };
  const destination = tokens[0];
  const amount = tokens[1];
  if (tokens.length === 2) return { ok: true, destination, amount, asset: "XLM" };
  if (tokens.length === 3) {
    if (tokens[2].toUpperCase() === "XLM") return { ok: true, destination, amount, asset: "XLM" };
    const colon = tokens[2].split(":");
    if (colon.length === 2) return { ok: true, destination, amount, asset: { code: colon[0], issuer: colon[1] } };
  }
  if (tokens.length === 4) return { ok: true, destination, amount, asset: { code: tokens[2], issuer: tokens[3] } };
  return { ok: false, message: "Use XLM, or an issued asset as CODE:ISSUER or CODE ISSUER." };
}

export async function handleMessage(text: string, chatId: number, deps: BotDeps): Promise<string> {
  if (looksLikeSecret(text)) {
    return reply("That looks like a secret key or recovery phrase. It was not processed. Never share it with anyone, and consider that account compromised.");
  }
  const match = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return HELP;
  const command = match[1].toLowerCase();
  const argument = (match[2] ?? "").trim();

  if (command === "start" || command === "help") return HELP;
  if (command !== "verify" && command !== "balance" && command !== "watch" && command !== "unwatch" && command !== "request") return HELP;

  if (command === "unwatch") {
    if (!deps.watches) return reply("Watching is unavailable because this bot was not configured with a watch manager.");
    return deps.watches.unwatch(chatId, argument || undefined);
  }

  if (command === "watch") {
    if (!deps.limiter.allow(chatId)) return reply("Too many checks from this chat. Wait a minute and try again.");
    if (!isValidStellarPublicKey(argument)) return reply("Send a Testnet public G-address, for example /watch G....");
    if (!deps.watches) return reply("Watching is unavailable in this bot configuration.");
    const watched = await deps.watches.watch(chatId, argument);
    if (!watched.ok) return reply(watched.message);
    return reply(`Now watching ${argument}. New incoming Testnet payments will be announced as "incoming payment seen". Existing payments are excluded; alerts stop if the bot restarts.`);
  }

  if (command === "request") {
    if (!deps.limiter.allow(chatId)) return reply("Too many checks from this chat. Wait a minute and try again.");
    const parsed = parseRequestArgument(argument);
    if (!parsed.ok) return reply(parsed.message);
    const created = createTestnetPaymentRequest(parsed.destination, parsed.amount, parsed.asset);
    if (!created.ok) return reply(created.message);
    const fragment = paymentRequestFragment(created.request);
    const asset = typeof created.request.asset === "string" ? "XLM (native)" : `${created.request.asset.code} (issuer ${created.request.asset.issuer})`;
    return reply("Feyo Testnet payment request:", `To: ${created.request.destination}`, `Amount: ${created.request.amount}`, `Asset: ${asset}`, `https://feyo-silk.vercel.app/app/requests${fragment}`);
  }

  if (!deps.limiter.allow(chatId)) return reply("Too many checks from this chat. Wait a minute and try again.");

  if (command === "verify") {
    const fragment = /#\S+/.exec(argument)?.[0];
    const parsed = fragment ? parseReceiptFragment(fragment) : null;
    if (!parsed) return reply("NOT CHECKED: send a complete Feyo receipt link. Nothing was verified.");
    return describeVerification(await deps.verify(parsed.expected));
  }

  if (!isValidStellarPublicKey(argument)) return reply("Send a Testnet public address that starts with G.");
  const result = await deps.readBalances(argument);
  if (result.ok) return describeBalances(result.value);
  if (result.error.code === "unfunded_account") return reply("This account is not funded on Testnet.");
  return reply("COULD NOT CHECK: Testnet balances are unavailable right now. This does not mean the balance is zero.");
}
