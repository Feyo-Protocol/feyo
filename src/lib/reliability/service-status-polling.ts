import {
  readHorizonStatus,
  readRpcStatus,
  singleFlight,
  type ServiceStatus,
} from "../stellar/network-status";

export interface StellarServicesSnapshot {
  horizon: ServiceStatus;
  rpc: ServiceStatus;
  checkedAtIso: string;
}

export interface VisibilitySource {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface ServiceStatusPollerOptions {
  readStatus?: () => Promise<StellarServicesSnapshot>;
  onUpdate: (snapshot: StellarServicesSnapshot) => void;
  intervalMs?: number;
  visibility?: VisibilitySource | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface ServiceStatusPoller {
  start(): void;
  refreshNow(): Promise<void>;
  stop(): void;
  isPaused(): boolean;
}

export function createStellarStatusReader(options: { fetchImpl?: typeof fetch; now?: () => number } = {}): () => Promise<StellarServicesSnapshot> {
  const now = options.now ?? Date.now;
  return singleFlight(async () => {
    const [horizon, rpc] = await Promise.all([
      readHorizonStatus({ fetchImpl: options.fetchImpl, now }),
      readRpcStatus({ fetchImpl: options.fetchImpl }),
    ]);
    return {
      horizon,
      rpc,
      checkedAtIso: new Date(now()).toISOString(),
    };
  });
}

/**
 * Periodically refreshes Stellar Testnet service status and pauses immediately
 * whenever the page is hidden (`document.hidden === true`).
 */
export function createServiceStatusPoller(options: ServiceStatusPollerOptions): ServiceStatusPoller {
  const readStatus = options.readStatus ?? createStellarStatusReader();
  const intervalMs = options.intervalMs ?? 30_000;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const visibility =
    options.visibility !== undefined
      ? options.visibility
      : typeof document !== "undefined"
        ? document
        : null;

  let stopped = false;
  let timerHandle: unknown = null;

  const cancelTimer = () => {
    if (timerHandle !== null) {
      clearTimer(timerHandle);
      timerHandle = null;
    }
  };

  const isHidden = () => Boolean(visibility?.hidden);

  const scheduleNext = () => {
    cancelTimer();
    if (stopped || isHidden()) return;
    timerHandle = setTimer(() => {
      timerHandle = null;
      if (stopped || isHidden()) return;
      void refreshNow().finally(() => {
        if (!stopped && !isHidden()) scheduleNext();
      });
    }, intervalMs);
  };

  const refreshNow = async () => {
    if (stopped) return;
    const snapshot = await readStatus();
    if (!stopped) options.onUpdate(snapshot);
  };

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isHidden()) {
      cancelTimer();
    } else {
      void refreshNow().finally(() => {
        if (!stopped && !isHidden()) scheduleNext();
      });
    }
  };

  return {
    start() {
      stopped = false;
      visibility?.addEventListener("visibilitychange", onVisibilityChange);
      if (!isHidden()) {
        void refreshNow().finally(() => {
          if (!stopped && !isHidden()) scheduleNext();
        });
      }
    },
    refreshNow,
    stop() {
      stopped = true;
      cancelTimer();
      visibility?.removeEventListener("visibilitychange", onVisibilityChange);
    },
    isPaused() {
      return stopped || isHidden();
    },
  };
}
