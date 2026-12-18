import { paymentSignerError, signerLimit } from "./signers";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

export type SourceSequenceResult =
  | { ok: true; sequence: string }
  | { ok: false; code: "invalid_source" | "signer_limit" | "unavailable" | "cancelled" };

/** Fresh, bounded Testnet read before asking a wallet to sign a preview. */
export async function readTestnetSourceSequence(
  source: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<SourceSequenceResult> {
  if (!isValidStellarPublicKey(source)) return { ok: false, code: "invalid_source" };
  if (options.signal?.aborted) return { ok: false, code: "cancelled" };
  const controller = new AbortController();
  const abort = () => controller.abort();
  let cancel: (() => void) | undefined;
  options.signal?.addEventListener("abort", abort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async (): Promise<SourceSequenceResult> => {
      const response = await (options.fetchImpl ?? fetch)(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${source}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) return { ok: false, code: "unavailable" };
      const body: unknown = await response.json();
      if (!body || typeof body !== "object" || !("account_id" in body) || body.account_id !== source ||
        !("sequence" in body) || typeof body.sequence !== "string" || !/^(?:0|[1-9]\d{0,18})$/.test(body.sequence)) {
        return { ok: false, code: "unavailable" };
      }
      const error = paymentSignerError(body, source);
      if (error) return { ok: false, code: error === signerLimit ? "signer_limit" : "unavailable" };
      return { ok: true, sequence: body.sequence };
    })();
    const deadline = new Promise<SourceSequenceResult>((resolve) => {
      timeout = setTimeout(() => { controller.abort(); resolve({ ok: false, code: "unavailable" }); },
        Math.min(Math.max(options.timeoutMs ?? 10_000, 1), 30_000));
    });
    const cancelled = new Promise<SourceSequenceResult>((resolve) => {
      if (options.signal?.aborted) resolve({ ok: false, code: "cancelled" });
      else if (options.signal) {
        cancel = () => resolve({ ok: false, code: "cancelled" });
        options.signal.addEventListener("abort", cancel, { once: true });
      }
    });
    return await Promise.race([work, deadline, cancelled]);
  } catch {
    return { ok: false, code: options.signal?.aborted ? "cancelled" : "unavailable" };
  } finally {
    if (timeout) clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    if (cancel) options.signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
}
