import type { Result } from "../../src/lib/result";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";
import {
  fetchIncomingPayments,
  type IncomingPayment,
  type IncomingPaymentPage,
  type IncomingPaymentsError,
} from "../../src/lib/stellar/incoming-payments";

/**
 * In-memory shared incoming-payment watcher for the Telegram bot.
 *
 * - Keeps watched addresses in memory only (cleared on restart).
 * - Shares one Horizon reader when multiple chats watch the same address.
 * - Says "Incoming payment seen", never "paid" or "verified".
 * - Backs off on errors and HTTP 429 rate limits.
 */

export const WATCHER_TESTNET_NOTICE = "Stellar Testnet, no real value.";

export interface WatcherOptions {
  readIncomingPayments?: (
    address: string,
    options?: { cursor?: string; limit?: number; signal?: AbortSignal },
  ) => Promise<Result<IncomingPaymentPage, IncomingPaymentsError>>;
  now?: () => number;
  baseIntervalMs?: number;
  rateLimitMinBackoffMs?: number;
  maxBackoffMs?: number;
  maxPerChat?: number;
  maxTotalAddresses?: number;
  maxPages?: number;
}

export type WatchResult =
  | { ok: true; alreadyWatching: boolean; address: string; baselineReady: boolean; activeForChat: number }
  | { ok: false; reason: "invalid_address" | "chat_limit" | "total_limit"; message: string };

export type UnwatchResult =
  | { ok: true; removed: string[] }
  | { ok: false; reason: "invalid_address" | "not_watching"; message: string };

export interface PollDueSummary {
  addressesPolled: number;
  alertsSent: number;
  errors: number;
}

interface SubscriberState {
  /** null while waiting for the very first successful baseline read. */
  lastDeliveredOperationId: string | null;
}

interface AddressWatchState {
  address: string;
  initialized: boolean;
  latestKnownOperationId: string | null;
  subscribers: Map<number, SubscriberState>;
  nextPollAt: number;
  consecutiveFailures: number;
}

const DEFAULT_BASE_INTERVAL_MS = 30_000;
const DEFAULT_RATE_LIMIT_MIN_BACKOFF_MS = 60_000;
const DEFAULT_MAX_BACKOFF_MS = 600_000;
const DEFAULT_MAX_PER_CHAT = 5;
const DEFAULT_MAX_TOTAL_ADDRESSES = 50;
const DEFAULT_MAX_PAGES = 10;

const isNewerOp = (a: string, b: string) => BigInt(a) > BigInt(b);

function formatAsset(payment: IncomingPayment): string {
  return payment.asset.type === "native"
    ? "XLM"
    : `${payment.asset.code} (issuer ${payment.asset.issuer})`;
}

/** Formats an incoming payment alert. Never claims an order or invoice is paid. */
export function formatIncomingPaymentAlert(payment: IncomingPayment): string {
  return [
    "Incoming payment seen on Testnet:",
    `Amount: ${payment.amount} ${formatAsset(payment)}`,
    `To: ${payment.to}`,
    `From: ${payment.from}`,
    `Transaction: ${payment.transactionHash}`,
    "Note: an incoming payment alert is not a verified receipt or invoice confirmation.",
    "",
    WATCHER_TESTNET_NOTICE,
  ].join("\n");
}

export interface PaymentAlertWatcher {
  watch(chatId: number, address: string, signal?: AbortSignal): Promise<WatchResult>;
  unwatch(chatId: number, target: string): UnwatchResult;
  listForChat(chatId: number): string[];
  watchedAddressCount(): number;
  nextPollAtFor(address: string): number | null;
  pollDue(
    sendAlert: (chatId: number, text: string) => Promise<boolean>,
    signal?: AbortSignal,
  ): Promise<PollDueSummary>;
}

export function createPaymentAlertWatcher(options: WatcherOptions = {}): PaymentAlertWatcher {
  const readPayments =
    options.readIncomingPayments ??
    ((address: string, opts?: { cursor?: string; limit?: number; signal?: AbortSignal }) =>
      fetchIncomingPayments(address, {
        cursor: opts?.cursor,
        limit: opts?.limit,
        signal: opts?.signal,
        timeoutMs: 10_000,
      }));
  const now = options.now ?? Date.now;
  const baseIntervalMs = options.baseIntervalMs ?? DEFAULT_BASE_INTERVAL_MS;
  const rateLimitMinBackoffMs = options.rateLimitMinBackoffMs ?? DEFAULT_RATE_LIMIT_MIN_BACKOFF_MS;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const maxPerChat = options.maxPerChat ?? DEFAULT_MAX_PER_CHAT;
  const maxTotalAddresses = options.maxTotalAddresses ?? DEFAULT_MAX_TOTAL_ADDRESSES;
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;

  const addresses = new Map<string, AddressWatchState>();

  const chatAddresses = (chatId: number): string[] => {
    const out: string[] = [];
    for (const [address, state] of addresses) {
      if (state.subscribers.has(chatId)) out.push(address);
    }
    return out;
  };

  function computeBackoffMs(failures: number, rateLimited: boolean): number {
    const exp = baseIntervalMs * 2 ** Math.min(failures, 6);
    const bounded = rateLimited ? Math.max(rateLimitMinBackoffMs, exp) : exp;
    return Math.min(maxBackoffMs, bounded);
  }

  async function readHeadOperationId(
    address: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; head: string } | { ok: false; rateLimited: boolean }> {
    try {
      const page = await readPayments(address, { limit: 1, signal });
      if (page.ok) {
        const newest = page.value.payments[0]?.operationId ?? "0";
        return { ok: true, head: newest };
      }
      if (page.error.code === "unfunded_account") {
        return { ok: true, head: "0" };
      }
      return { ok: false, rateLimited: page.error.code === "rate_limited" };
    } catch {
      return { ok: false, rateLimited: false };
    }
  }

  return {
    async watch(chatId, rawAddress, signal) {
      const address = rawAddress.trim();
      if (!isValidStellarPublicKey(address)) {
        return {
          ok: false,
          reason: "invalid_address",
          message: "Send a Testnet public address that starts with G.",
        };
      }

      const existing = addresses.get(address);
      if (existing?.subscribers.has(chatId)) {
        return {
          ok: true,
          alreadyWatching: true,
          address,
          baselineReady: existing.initialized,
          activeForChat: chatAddresses(chatId).length,
        };
      }

      const currentForChat = chatAddresses(chatId);
      if (currentForChat.length >= maxPerChat) {
        return {
          ok: false,
          reason: "chat_limit",
          message: `You can watch at most ${maxPerChat} addresses per chat. Use /unwatch <address> first.`,
        };
      }

      if (!existing && addresses.size >= maxTotalAddresses) {
        return {
          ok: false,
          reason: "total_limit",
          message: "The bot is already watching the maximum number of addresses. Try again later.",
        };
      }

      // Establish a baseline for this subscriber so payments before /watch are never announced.
      const headRead = await readHeadOperationId(address, signal);
      const t = now();

      if (existing) {
        const baseline = headRead.ok
          ? headRead.head
          : existing.latestKnownOperationId;
        existing.subscribers.set(chatId, { lastDeliveredOperationId: baseline });
        if (headRead.ok && (!existing.latestKnownOperationId || isNewerOp(headRead.head, existing.latestKnownOperationId))) {
          existing.latestKnownOperationId = headRead.head;
        }
        return {
          ok: true,
          alreadyWatching: false,
          address,
          baselineReady: baseline !== null,
          activeForChat: currentForChat.length + 1,
        };
      }

      const state: AddressWatchState = {
        address,
        initialized: headRead.ok,
        latestKnownOperationId: headRead.ok ? headRead.head : null,
        subscribers: new Map([[chatId, { lastDeliveredOperationId: headRead.ok ? headRead.head : null }]]),
        consecutiveFailures: headRead.ok ? 0 : 1,
        nextPollAt: headRead.ok ? t + baseIntervalMs : t + computeBackoffMs(1, headRead.rateLimited),
      };
      addresses.set(address, state);

      return {
        ok: true,
        alreadyWatching: false,
        address,
        baselineReady: headRead.ok,
        activeForChat: currentForChat.length + 1,
      };
    },

    unwatch(chatId, rawTarget) {
      const target = rawTarget.trim();
      if (!target || target.toLowerCase() === "all") {
        const owned = chatAddresses(chatId);
        if (owned.length === 0) {
          return {
            ok: false,
            reason: "not_watching",
            message: "This chat is not watching any addresses.",
          };
        }
        for (const address of owned) {
          const entry = addresses.get(address);
          if (entry) {
            entry.subscribers.delete(chatId);
            if (entry.subscribers.size === 0) addresses.delete(address);
          }
        }
        return { ok: true, removed: owned };
      }

      if (!isValidStellarPublicKey(target)) {
        return {
          ok: false,
          reason: "invalid_address",
          message: "Send /unwatch <G-address> or /unwatch all.",
        };
      }

      const entry = addresses.get(target);
      if (!entry?.subscribers.has(chatId)) {
        return {
          ok: false,
          reason: "not_watching",
          message: `This chat is not watching ${target}.`,
        };
      }

      entry.subscribers.delete(chatId);
      if (entry.subscribers.size === 0) addresses.delete(target);
      return { ok: true, removed: [target] };
    },

    listForChat(chatId) {
      return chatAddresses(chatId);
    },

    watchedAddressCount() {
      return addresses.size;
    },

    nextPollAtFor(address) {
      return addresses.get(address)?.nextPollAt ?? null;
    },

    async pollDue(sendAlert, signal) {
      const summary: PollDueSummary = { addressesPolled: 0, alertsSent: 0, errors: 0 };
      const t = now();

      for (const entry of addresses.values()) {
        if (signal?.aborted) break;
        if (entry.subscribers.size === 0) continue;
        if (t < entry.nextPollAt) continue;

        summary.addressesPolled += 1;

        // Find the oldest checkpoint among initialized subscribers so every chat catches up.
        let minCheckpoint: string | null = null;
        for (const sub of entry.subscribers.values()) {
          if (sub.lastDeliveredOperationId === null) continue;
          if (minCheckpoint === null || BigInt(sub.lastDeliveredOperationId) < BigInt(minCheckpoint)) {
            minCheckpoint = sub.lastDeliveredOperationId;
          }
        }

        const fresh: IncomingPayment[] = [];
        let cursor: string | undefined;
        let newest: string | null = entry.latestKnownOperationId;
        let failed = false;
        let rateLimited = false;
        let unfunded = false;

        for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
          let read: Result<IncomingPaymentPage, IncomingPaymentsError>;
          try {
            read = await readPayments(entry.address, { cursor, signal });
          } catch {
            failed = true;
            break;
          }

          if (!read.ok) {
            if (read.error.code === "unfunded_account") {
              unfunded = true;
              break;
            }
            failed = true;
            rateLimited = read.error.code === "rate_limited";
            break;
          }

          let reachedMin = false;
          for (const payment of read.value.payments) {
            if (newest === null || isNewerOp(payment.operationId, newest)) {
              newest = payment.operationId;
            }
            if (minCheckpoint !== null && !isNewerOp(payment.operationId, minCheckpoint)) {
              reachedMin = true;
            } else if (minCheckpoint !== null) {
              fresh.push(payment);
            }
          }

          if (minCheckpoint === null || reachedMin || read.value.nextCursor === null) {
            break;
          }
          cursor = read.value.nextCursor;
        }

        if (failed) {
          summary.errors += 1;
          entry.consecutiveFailures += 1;
          entry.nextPollAt = now() + computeBackoffMs(entry.consecutiveFailures, rateLimited);
          continue;
        }

        entry.consecutiveFailures = 0;
        entry.nextPollAt = now() + baseIntervalMs;

        const baselineHead = unfunded ? (newest ?? "0") : (newest ?? "0");
        entry.latestKnownOperationId = baselineHead;
        entry.initialized = true;

        // Any subscriber that did not have a baseline yet starts from now without announcing old payments.
        for (const sub of entry.subscribers.values()) {
          if (sub.lastDeliveredOperationId === null) {
            sub.lastDeliveredOperationId = baselineHead;
          }
        }

        // Deduplicate by operationId and sort oldest-first for chronological delivery.
        const unique = new Map<string, IncomingPayment>();
        for (const payment of fresh) unique.set(payment.operationId, payment);
        const ordered = [...unique.values()].sort((a, b) =>
          isNewerOp(a.operationId, b.operationId) ? 1 : -1,
        );

        for (const [chatId, sub] of entry.subscribers.entries()) {
          if (signal?.aborted) break;
          for (const payment of ordered) {
            if (
              sub.lastDeliveredOperationId !== null &&
              !isNewerOp(payment.operationId, sub.lastDeliveredOperationId)
            ) {
              continue;
            }
            let delivered = false;
            try {
              delivered = await sendAlert(chatId, formatIncomingPaymentAlert(payment));
            } catch {
              delivered = false;
            }
            if (!delivered) {
              summary.errors += 1;
              // Keep sub.lastDeliveredOperationId unchanged so this chat retries next poll.
              break;
            }
            sub.lastDeliveredOperationId = payment.operationId;
            summary.alertsSent += 1;
          }
        }
      }

      return summary;
    },
  };
}
