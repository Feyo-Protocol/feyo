import { STELLAR_TESTNET_HORIZON_URL } from "./network";

/**
 * Detects Stellar Testnet resets purely from Horizon network data
 * (network passphrase, latest ledger sequence regression, and optional ledger
 * hash continuity) compared against what this browser previously observed.
 *
 * A missing or unfunded account NEVER triggers reset detection.
 * Detecting a reset NEVER deletes any saved user data.
 */

export const TESTNET_RESET_STORAGE_KEY = "feyo.testnet.network-epoch.v1";
export const STELLAR_TESTNET_RESET_URL =
  "https://developers.stellar.org/docs/networks/testnet#testnet-reset";

const DEFAULT_TIMEOUT_MS = 8_000;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;
/** Horizon servers can be slightly behind each other. A smaller drop alone is not a reset. */
const MAX_PROVIDER_LAG_LEDGERS = 1_000;

export interface ObservedTestnetEpoch {
  readonly version: 1;
  readonly networkPassphrase: string;
  readonly highestLedger: number;
  readonly elderLedger?: number;
  readonly sampleLedger?: number;
  readonly sampleLedgerHash?: string;
  readonly observedAt: string;
  /** Set when a Testnet reset is detected; preserved so pre-reset data stays marked. */
  readonly resetDetectedAt?: string;
  readonly previousHighestLedger?: number;
  readonly previousNetworkPassphrase?: string;
  readonly resetReason?: string;
}

export type TestnetResetCheckResult =
  | { readonly status: "normal"; readonly epoch: ObservedTestnetEpoch }
  | {
      readonly status: "reset_detected";
      readonly epoch: ObservedTestnetEpoch;
      readonly reason: string;
    }
  | { readonly status: "unavailable" };

export interface TestnetResetCheckOptions {
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

type StorageRead = Pick<Storage, "getItem">;
type StorageReadWrite = Pick<Storage, "getItem" | "setItem">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function validIso(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

export function readObservedTestnetEpoch(
  storage: StorageRead | null,
): ObservedTestnetEpoch | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(TESTNET_RESET_STORAGE_KEY);
    if (!raw || raw.length > 4096) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return null;
    const networkPassphrase =
      typeof parsed.networkPassphrase === "string" && parsed.networkPassphrase.trim().length > 0
        ? parsed.networkPassphrase
        : null;
    const highestLedger = positiveInt(parsed.highestLedger);
    const observedAt = validIso(parsed.observedAt);
    if (!networkPassphrase || !highestLedger || !observedAt) return null;

    const elderLedger = positiveInt(parsed.elderLedger) ?? undefined;
    const sampleLedger = positiveInt(parsed.sampleLedger) ?? undefined;
    const sampleLedgerHash =
      typeof parsed.sampleLedgerHash === "string" && HASH_PATTERN.test(parsed.sampleLedgerHash)
        ? parsed.sampleLedgerHash.toLowerCase()
        : undefined;
    const resetDetectedAt = validIso(parsed.resetDetectedAt) ?? undefined;
    const previousHighestLedger = positiveInt(parsed.previousHighestLedger) ?? undefined;
    const previousNetworkPassphrase =
      typeof parsed.previousNetworkPassphrase === "string" &&
      parsed.previousNetworkPassphrase.trim().length > 0
        ? parsed.previousNetworkPassphrase
        : undefined;
    const resetReason =
      typeof parsed.resetReason === "string" && parsed.resetReason.trim().length > 0
        ? parsed.resetReason.slice(0, 300)
        : undefined;

    return {
      version: 1,
      networkPassphrase,
      highestLedger,
      ...(elderLedger !== undefined ? { elderLedger } : {}),
      ...(sampleLedger !== undefined && sampleLedgerHash !== undefined
        ? { sampleLedger, sampleLedgerHash }
        : {}),
      observedAt,
      ...(resetDetectedAt !== undefined ? { resetDetectedAt } : {}),
      ...(previousHighestLedger !== undefined ? { previousHighestLedger } : {}),
      ...(previousNetworkPassphrase !== undefined ? { previousNetworkPassphrase } : {}),
      ...(resetReason !== undefined ? { resetReason } : {}),
    };
  } catch {
    return null;
  }
}

export function writeObservedTestnetEpoch(
  storage: StorageReadWrite | null,
  epoch: ObservedTestnetEpoch,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(TESTNET_RESET_STORAGE_KEY, JSON.stringify(epoch));
    return true;
  } catch {
    return false;
  }
}

async function fetchHorizonJson(
  path: string,
  options: TestnetResetCheckOptions,
): Promise<{ status: number; body: unknown } | null> {
  if (options.signal?.aborted) return null;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, timeoutMs);
    });
    const request = (options.fetchImpl ?? globalThis.fetch)(
      `${STELLAR_TESTNET_HORIZON_URL}${path}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      },
    )
      .then(async (response) => ({
        status: response.status,
        body: response.ok ? await response.json() : null,
      }))
      .catch(() => null);
    return await Promise.race([request, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    controller.abort();
  }
}

interface HorizonRootSnapshot {
  readonly networkPassphrase: string;
  readonly latestLedger: number;
  readonly elderLedger?: number;
}

export function parseHorizonRootSnapshot(body: unknown): HorizonRootSnapshot | null {
  if (!isRecord(body)) return null;
  const networkPassphrase =
    typeof body.network_passphrase === "string" && body.network_passphrase.trim().length > 0
      ? body.network_passphrase.trim()
      : null;
  const latestLedger =
    positiveInt(body.history_latest_ledger) ?? positiveInt(body.core_latest_ledger);
  if (!networkPassphrase || !latestLedger) return null;
  const elderLedger = positiveInt(body.history_elder_ledger) ?? undefined;
  return {
    networkPassphrase,
    latestLedger,
    ...(elderLedger !== undefined ? { elderLedger } : {}),
  };
}

async function readLatestLedgerSample(
  options: TestnetResetCheckOptions,
): Promise<{ sampleLedger: number; sampleLedgerHash: string } | null> {
  const res = await fetchHorizonJson("/ledgers?order=desc&limit=1", options);
  if (!res || res.status !== 200 || !isRecord(res.body) || !isRecord(res.body._embedded) || !Array.isArray(res.body._embedded.records)) return null;
  const rec: unknown = res.body._embedded.records[0];
  if (!isRecord(rec)) return null;
  const sampleLedger = positiveInt(rec.sequence);
  return sampleLedger && typeof rec.hash === "string" && HASH_PATTERN.test(rec.hash)
    ? { sampleLedger, sampleLedgerHash: rec.hash.toLowerCase() }
    : null;
}

/**
 * Compares live Horizon root network data against this browser's previously recorded
 * Testnet observation. Detects resets from:
 *   1. Network passphrase change
 *   2. Ledger sequence regression larger than normal lag between Horizon servers
 *   3. Ledger hash mismatch when re-checking a previously observed ledger sequence
 *
 * Missing accounts are never queried or treated as a reset signal.
 */
export async function checkForTestnetReset(
  storage: StorageReadWrite | null,
  options: TestnetResetCheckOptions = {},
): Promise<TestnetResetCheckResult> {
  const rootRes = await fetchHorizonJson("/", options);
  if (!rootRes || rootRes.status !== 200) return { status: "unavailable" };
  const live = parseHorizonRootSnapshot(rootRes.body);
  if (!live) return { status: "unavailable" };

  const nowIso = (options.now ?? (() => new Date()))().toISOString();
  const previous = readObservedTestnetEpoch(storage);

  if (!previous) {
    const sample = await readLatestLedgerSample(options);
    const baseline: ObservedTestnetEpoch = {
      version: 1,
      networkPassphrase: live.networkPassphrase,
      highestLedger: live.latestLedger,
      ...(live.elderLedger !== undefined ? { elderLedger: live.elderLedger } : {}),
      ...(sample ?? {}),
      observedAt: nowIso,
    };
    writeObservedTestnetEpoch(storage, baseline);
    return { status: "normal", epoch: baseline };
  }

  let resetReason: string | null = null;
  if (live.networkPassphrase !== previous.networkPassphrase) {
    resetReason = `The Testnet network passphrase changed from what this browser observed before.`;
  } else {
    let sameHistory = false;
    if (
      previous.sampleLedger !== undefined &&
      previous.sampleLedgerHash !== undefined &&
      (live.elderLedger === undefined || previous.sampleLedger >= live.elderLedger) &&
      previous.sampleLedger <= live.latestLedger
    ) {
      const ledgerRes = await fetchHorizonJson(`/ledgers/${previous.sampleLedger}`, options);
      if (
        ledgerRes &&
        ledgerRes.status === 200 &&
        isRecord(ledgerRes.body) &&
        typeof ledgerRes.body.hash === "string" &&
        HASH_PATTERN.test(ledgerRes.body.hash)
      ) {
        sameHistory = ledgerRes.body.hash.toLowerCase() === previous.sampleLedgerHash;
        if (!sameHistory) {
          resetReason = `Ledger ${previous.sampleLedger} now has a different hash than this browser recorded earlier, confirming a Testnet reset.`;
        }
      }
    }
    if (!resetReason && !sameHistory && previous.highestLedger - live.latestLedger > MAX_PROVIDER_LAG_LEDGERS) {
      resetReason = `Testnet ledger history restarted: this browser previously saw ledger ${previous.highestLedger}, and Horizon now reports ledger ${live.latestLedger}.`;
    }
  }

  if (resetReason) {
    const updated: ObservedTestnetEpoch = {
      version: 1,
      networkPassphrase: live.networkPassphrase,
      highestLedger: live.latestLedger,
      ...(live.elderLedger !== undefined ? { elderLedger: live.elderLedger } : {}),
      ...((await readLatestLedgerSample(options)) ?? {}),
      observedAt: nowIso,
      resetDetectedAt: nowIso,
      previousHighestLedger: previous.highestLedger,
      previousNetworkPassphrase: previous.networkPassphrase,
      resetReason,
    };
    writeObservedTestnetEpoch(storage, updated);
    return { status: "reset_detected", epoch: updated, reason: resetReason };
  }

  // No new reset on this check; preserve any previously detected reset record so
  // pre-reset attempts and receipts remain clearly marked until the user clears them.
  const nextHighest = Math.max(previous.highestLedger, live.latestLedger);
  const updated: ObservedTestnetEpoch = {
    ...previous,
    highestLedger: nextHighest,
    ...(live.elderLedger !== undefined ? { elderLedger: live.elderLedger } : {}),
    observedAt: nowIso,
  };
  writeObservedTestnetEpoch(storage, updated);

  if (updated.resetDetectedAt) {
    return {
      status: "reset_detected",
      epoch: updated,
      reason:
        updated.resetReason ??
        "A Stellar Testnet reset was detected earlier in this browser.",
    };
  }

  return { status: "normal", epoch: updated };
}

/**
 * True when a saved attempt or receipt predates the detected Testnet reset.
 * Uses the recorded reset timestamp (and optional pre-reset ledger watermark).
 */
export function isFromBeforeReset(
  input: { readonly createdAt?: string; readonly ledger?: number },
  epoch: ObservedTestnetEpoch | null,
): boolean {
  if (!epoch?.resetDetectedAt) return false;
  const resetMs = Date.parse(epoch.resetDetectedAt);
  if (!Number.isFinite(resetMs)) return false;

  if (input.createdAt !== undefined) {
    const createdMs = Date.parse(input.createdAt);
    if (Number.isFinite(createdMs)) {
      return createdMs <= resetMs;
    }
  }
  if (
    input.ledger !== undefined &&
    epoch.previousHighestLedger !== undefined &&
    input.ledger <= epoch.previousHighestLedger
  ) {
    return true;
  }
  return false;
}

/** Convenience helper used by payment/claim submission guards. */
export function isSavedAttemptFromBeforeReset(
  storage: StorageRead | null,
  createdAt?: string,
): boolean {
  const epoch = readObservedTestnetEpoch(storage);
  if (!epoch?.resetDetectedAt) return false;
  if (!createdAt) return true;
  return isFromBeforeReset({ createdAt }, epoch);
}
