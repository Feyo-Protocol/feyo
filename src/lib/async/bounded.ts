/** Bound the whole operation, including transports/body readers that ignore abort. */
export async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
  if (options.signal?.aborted) throw Error("Read cancelled");
  const ms = options.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(ms) || ms < 1 || ms > 30_000) throw Error("Invalid read deadline");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      stop = () => { controller.abort(); reject(Error("Read cancelled or timed out")); };
      timer = setTimeout(stop, ms);
      options.signal?.addEventListener("abort", stop, { once: true });
      if (options.signal?.aborted) stop();
    });
    return await Promise.race([deadline, Promise.resolve().then(() => work(controller.signal))]);
  } finally {
    if (timer) clearTimeout(timer);
    if (stop) options.signal?.removeEventListener("abort", stop);
    controller.abort();
  }
}

/** Production fetch responses are streamed so a hostile body cannot grow without limit. */
export async function limitedText(response: Response, signal: AbortSignal, maxBytes = 512_000): Promise<string> {
  if (signal.aborted) throw Error("Read cancelled");
  const length = response.headers?.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes)) throw Error("Response too large");
  if (!response.body?.getReader) {
    const text = await response.text();
    if (signal.aborted || new TextEncoder().encode(text).length > maxBytes) throw Error("Invalid response size");
    return text;
  }
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", stop, { once: true });
  let size = 0, text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    while (true) {
      const part = await reader.read();
      if (signal.aborted) throw Error("Read cancelled");
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) throw Error("Response too large");
      text += decoder.decode(part.value, { stream: true });
    }
    return text + decoder.decode();
  } finally { signal.removeEventListener("abort", stop); stop(); }
}
export async function limitedJson(response: Response, signal: AbortSignal, maxBytes?: number): Promise<unknown> {
  return JSON.parse(await limitedText(response, signal, maxBytes));
}
