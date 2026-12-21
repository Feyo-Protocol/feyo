import { parseReceiptFragment } from "../../src/lib/payments/receipt-link";
import {
  createTestnetPaymentRequest,
  isIssuedRequestAsset,
  paymentRequestFragment,
  type RequestIssuedAsset,
} from "../../src/lib/payments/request";
import type { Result } from "../../src/lib/result";
import { siteOrigin } from "../../src/lib/seo/site";
import {
  fetchTestnetAccountBalances,
  type StellarBalanceError,
  type TestnetAccountBalances,
} from "../../src/lib/stellar/account-balances";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";
import { fetchIncomingPayments } from "../../src/lib/stellar/incoming-payments";
import {
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
  type TestnetPaymentVerificationResult,
} from "../../src/lib/stellar/payment-verification";
import {
  createPaymentAlertWatcher,
  type PaymentAlertWatcher,
  type WatcherOptions,
} from "./watcher";

/**
 * Read-only Telegram bot logic. It answers with what the Stellar Testnet ledger shows and never
 * signs, submits or persists anything to disk. Transport lives in `poller.ts`.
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
  watcher?: PaymentAlertWatcher;
  /** Explicit Feyo web origin used for /request links (validated via siteOrigin). */
  appOrigin?: string;
}

export interface CreateBotDepsOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  limiter?: ChatLimiter;
  watcher?: PaymentAlertWatcher;
  watcherOptions?: WatcherOptions;
  appOrigin?: string;
}

/** Real dependencies: the shared verifier, balance reader, and in-memory incoming-payment watcher. */
export function createBotDeps(options: CreateBotDepsOptions = {}): BotDeps {
  const timeoutMs = options.timeoutMs ?? 10_000;
  return {
    verify: (expected) => verifyTestnetPaymentWithTimeout(expected, { timeoutMs }),
    readBalances: (address) => fetchTestnetAccountBalances(address, { fetchImpl: options.fetchImpl, timeoutMs }),
    limiter: options.limiter ?? createChatLimiter(),
    watcher:
      options.watcher ??
      createPaymentAlertWatcher({
        readIncomingPayments: (address, opts) =>
          fetchIncomingPayments(address, {
            fetchImpl: options.fetchImpl,
            cursor: opts?.cursor,
            limit: opts?.limit,
            signal: opts?.signal,
            timeoutMs,
          }),
        ...options.watcherOptions,
      }),
    appOrigin: siteOrigin(options.appOrigin),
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
  "Feyo Testnet checker (read-only).",
  "/verify <receipt link> - check a Feyo receipt link against the Testnet ledger",
  "/balance <address> - show the Testnet balances of an account",
  "/watch <address> - alert this chat when a new incoming Testnet payment is seen (in memory only)",
  "/unwatch <address|all> - stop incoming payment alerts for an address or for all addresses",
  "/request <address> <amount> [XLM | CODE:ISSUER] - create a Testnet payment request link",
  "Never send a secret key or recovery phrase. Alerts are kept in memory only and stop if the bot restarts.",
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

function parseRequestCommand(argument: string):
  | { ok: true; destination: string; amount: string; asset: "XLM" | RequestIssuedAsset }
  | { ok: false; message: string } {
  const usage = "Usage: /request <G-or-M-address> <amount> [XLM | CODE:ISSUER]";
  const parts = argument.split(/\s+/).filter(Boolean);
  if (parts.length < 2 || parts.length > 4) {
    return { ok: false, message: usage };
  }
  const [destination, amount, assetPart, issuerPart] = parts;
  if (!assetPart || assetPart.toUpperCase() === "XLM") {
    if (issuerPart) {
      return { ok: false, message: "XLM is the native asset and does not take an issuer. " + usage };
    }
    return { ok: true, destination, amount, asset: "XLM" };
  }
  if (issuerPart) {
    if (assetPart.includes(":")) {
      return { ok: false, message: "Use either CODE:ISSUER or CODE ISSUER, not both. " + usage };
    }
    return { ok: true, destination, amount, asset: { code: assetPart, issuer: issuerPart } };
  }
  const colonIndex = assetPart.indexOf(":");
  if (colonIndex === -1 || assetPart.indexOf(":", colonIndex + 1) !== -1) {
    return { ok: false, message: "For an issued asset, pass CODE:ISSUER (for example USDC:G...). " + usage };
  }
  return {
    ok: true,
    destination,
    amount,
    asset: { code: assetPart.slice(0, colonIndex), issuer: assetPart.slice(colonIndex + 1) },
  };
}

function handleRequestCommand(argument: string, deps: BotDeps): string {
  const parsedArgs = parseRequestCommand(argument);
  if (!parsedArgs.ok) return reply(parsedArgs.message);

  const created = createTestnetPaymentRequest(
    parsedArgs.destination,
    parsedArgs.amount,
    parsedArgs.asset,
  );
  if (!created.ok) return reply(`Could not create payment request: ${created.message}`);

  const origin = siteOrigin(deps.appOrigin);
  const link = `${origin}/app/requests${paymentRequestFragment(created.request)}`;
  const assetLabel = isIssuedRequestAsset(created.request.asset)
    ? `${created.request.asset.code} (issuer ${created.request.asset.issuer})`
    : "XLM (native)";

  return reply(
    "Testnet payment request:",
    `To: ${created.request.destination}`,
    `Amount: ${created.request.amount}`,
    `Asset: ${assetLabel}`,
    `Link: ${link}`,
    "Note: a payment request link is unauthenticated and is not proof of payment.",
  );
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
  if (
    command !== "verify" &&
    command !== "balance" &&
    command !== "watch" &&
    command !== "unwatch" &&
    command !== "request"
  ) {
    return HELP;
  }
  if (!deps.limiter.allow(chatId)) return reply("Too many checks from this chat. Wait a minute and try again.");

  if (command === "verify") {
    const fragment = /#\S+/.exec(argument)?.[0];
    const parsed = fragment ? parseReceiptFragment(fragment) : null;
    if (!parsed) return reply("NOT CHECKED: send a complete Feyo receipt link. Nothing was verified.");
    return describeVerification(await deps.verify(parsed.expected));
  }

  if (command === "request") {
    return handleRequestCommand(argument, deps);
  }

  if (command === "watch") {
    if (!deps.watcher) {
      return reply("Incoming payment alerts are not enabled on this bot instance.");
    }
    const result = await deps.watcher.watch(chatId, argument);
    if (!result.ok) return reply(result.message);
    if (result.alreadyWatching) {
      return reply(
        `Already watching ${result.address} for new incoming Testnet payments.`,
        "Alerts are kept in memory only and stop if the bot restarts. Use /unwatch <address> to stop.",
      );
    }
    return reply(
      `Watching ${result.address} for new incoming Testnet payments.`,
      result.baselineReady
        ? "Only new incoming payments seen from now on will be announced."
        : "Horizon could not be reached for the initial baseline; older payments will still be skipped once connection returns.",
      "Alerts say 'incoming payment seen', never 'paid'. Watched addresses stay in memory only and stop if the bot restarts.",
      `Use /unwatch ${result.address} to stop.`,
    );
  }

  if (command === "unwatch") {
    if (!deps.watcher) {
      return reply("Incoming payment alerts are not enabled on this bot instance.");
    }
    const result = deps.watcher.unwatch(chatId, argument);
    if (!result.ok) return reply(result.message);
    return reply(
      result.removed.length === 1
        ? `Stopped watching ${result.removed[0]}.`
        : `Stopped watching ${result.removed.length} addresses.`,
    );
  }

  if (!isValidStellarPublicKey(argument)) return reply("Send a Testnet public address that starts with G.");
  const result = await deps.readBalances(argument);
  if (result.ok) return describeBalances(result.value);
  if (result.error.code === "unfunded_account") return reply("This account is not funded on Testnet.");
  return reply("COULD NOT CHECK: Testnet balances are unavailable right now. This does not mean the balance is zero.");
}
