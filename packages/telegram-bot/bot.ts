import { parseReceiptFragment } from "../../src/lib/payments/receipt-link";
import type { Result } from "../../src/lib/result";
import {
  fetchTestnetAccountBalances,
  type StellarBalanceError,
  type TestnetAccountBalances,
} from "../../src/lib/stellar/account-balances";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";
import {
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
  type TestnetPaymentVerificationResult,
} from "../../src/lib/stellar/payment-verification";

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
}

/** Real dependencies: the shared verifier with a per-check time limit, and the balance reader. */
export function createBotDeps(options: { fetchImpl?: typeof fetch; timeoutMs?: number; limiter?: ChatLimiter } = {}): BotDeps {
  return {
    verify: (expected) => verifyTestnetPaymentWithTimeout(expected, { timeoutMs: options.timeoutMs ?? 10_000 }),
    readBalances: (address) => fetchTestnetAccountBalances(address, { fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs ?? 10_000 }),
    limiter: options.limiter ?? createChatLimiter(),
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
  "Never send a secret key or recovery phrase. This bot stores no messages or addresses.",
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

export async function handleMessage(text: string, chatId: number, deps: BotDeps): Promise<string> {
  if (looksLikeSecret(text)) {
    return reply("That looks like a secret key or recovery phrase. It was not processed. Never share it with anyone, and consider that account compromised.");
  }
  const match = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return HELP;
  const command = match[1].toLowerCase();
  const argument = (match[2] ?? "").trim();

  if (command === "start" || command === "help") return HELP;
  if (command !== "verify" && command !== "balance") return HELP;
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
