import { withDeadline } from "../async/bounded";

export interface ReadObservation { provider: "Horizon" | "Stellar RPC"; ledger?: number }
export function observationLabel(observation: ReadObservation): string {
  return `Data from ${observation.provider} · ledger ${observation.ledger ?? "not reported"}`;
}
export function horizonLedger(response: Response): number | undefined {
  const raw = response.headers?.get("latest-ledger");
  const n = Number(raw);
  return raw && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(n) ? n : undefined;
}
export type HorizonRead =
  | { kind: "response"; status: number; body: unknown; observation: ReadObservation }
  | { kind: "unavailable"; reason: "timeout" | "network_error"; details: string }
  | { kind: "malformed"; observation: ReadObservation };

/** Reserve part of the total deadline for the independent RPC provider. Never retry a confirmed HTTP error other than 5xx. */
export async function readHorizon(url: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<HorizonRead> {
  try {
    return await withDeadline(async inner => {
      const response = await fetchImpl(url, { method: "GET", headers: { Accept: "application/json" }, signal: inner });
      const observation: ReadObservation = { provider: "Horizon", ledger: horizonLedger(response) };
      if (!response.ok) return { kind: "response", status: response.status, body: null, observation };
      try {
        return { kind: "response", status: response.status, body: await response.json(), observation };
      } catch (error) {
        if (inner.aborted || !(error instanceof SyntaxError)) throw error;
        return { kind: "malformed", observation };
      }
    }, { timeoutMs: Math.max(1, Math.floor(timeoutMs / 2)), signal });
  } catch (error) {
    return { kind: "unavailable", reason: error instanceof Error && error.message.includes("timed out") ? "timeout" : "network_error", details: error instanceof Error ? error.message : String(error) };
  }
}
export function rpcDeadline<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return withDeadline(work, { timeoutMs: Math.max(1, Math.ceil(timeoutMs / 2)), signal });
}
