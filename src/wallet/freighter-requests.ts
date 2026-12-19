type Timing = { now?: () => number; elapsed?: () => number; wait?: (ms: number) => Promise<void> };

/** The pinned bridge uses Date.now() + Math.random() for correlation. Separate
 * request starts so rounded IDs cannot alias; never wait for a wallet prompt
 * before allowing another account/network read to start. */
export function createFreighterRequestStarter(timing: Timing = {}) {
  const now = timing.now ?? Date.now;
  const elapsed = timing.elapsed ?? (() => performance.now());
  const wait = timing.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let previous: number | undefined;
  let queue = Promise.resolve();
  return function start<T>(request: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const dispatch = async () => {
        try {
          const began = elapsed();
          for (;;) {
            const current = now();
            if (!Number.isSafeInteger(current) || (previous !== undefined && current < previous)) throw Error("Wallet request clock changed");
            const remaining = previous === undefined ? 0 : 2 - (current - previous);
            if (remaining <= 0) { previous = current; break; }
            if (elapsed() - began >= 1000) throw Error("Wallet request clock unavailable");
            await wait(remaining);
          }
          // Resolve adopts the response promise; dispatch itself returns now.
          // A pending signature must not block fresh account/network checks.
          const response = request();
          const after = now();
          if (Number.isSafeInteger(after)) previous = Math.max(previous!, after);
          resolve(response);
        } catch (error) { reject(error); }
      };
      queue = queue.then(dispatch, dispatch);
    });
  };
}
