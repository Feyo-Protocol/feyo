/** Repeats a read while the page is visible. Hiding the page stops it; showing the page reads again. */
export const STATUS_REFRESH_MS = 30_000;

type VisibilitySource = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

export function pollWhileVisible(
  read: () => Promise<void>,
  options: { page: VisibilitySource; intervalMs?: number; setTimer?: (run: () => void, ms: number) => unknown; clearTimer?: (timer: unknown) => void },
): () => void {
  const intervalMs = options.intervalMs ?? STATUS_REFRESH_MS;
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  // Each start gets its own number, so a slow read from before the page was hidden cannot schedule another.
  let run = 0;

  const stop = () => {
    run += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const tick = async (current: number) => {
    timer = null;
    try { await read(); } catch { /* A failed read is shown by the reader; keep refreshing. */ }
    if (current === run) timer = setTimer(() => void tick(current), intervalMs);
  };
  const start = () => {
    stop();
    if (options.page.visibilityState !== "hidden") void tick(run);
  };

  options.page.addEventListener("visibilitychange", start);
  start();
  return () => {
    options.page.removeEventListener("visibilitychange", start);
    stop();
  };
}
