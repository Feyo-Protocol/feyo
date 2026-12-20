import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import NotFound from "../src/app/not-found";
import { ErrorFallbackView } from "../src/components/reliability/ErrorFallbackView";
import { PanelErrorBoundary } from "../src/components/reliability/PanelErrorBoundary";
import { ServiceStatusBanner } from "../src/components/reliability/ServiceStatusBanner";
import {
  detectSavedTestnetAttempt,
  SAVED_ATTEMPT_KEY_PREFIXES,
} from "../src/lib/reliability/saved-attempts";
import {
  createServiceStatusPoller,
  createStellarStatusReader,
  type StellarServicesSnapshot,
  type VisibilitySource,
} from "../src/lib/reliability/service-status-polling";

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const NOW = Date.parse("2026-12-20T09:00:00Z");

function fakeStorage(keys: string[]): Pick<Storage, "length" | "key"> {
  return {
    get length() {
      return keys.length;
    },
    key(index: number) {
      return keys[index] ?? null;
    },
  };
}

test("detectSavedTestnetAttempt detects every saved attempt prefix and fails closed on storage errors", () => {
  assert.deepEqual(detectSavedTestnetAttempt(fakeStorage(["feyo.theme", "other"])), {
    hasSavedAttempt: false,
    unreadable: false,
  });

  for (const prefix of SAVED_ATTEMPT_KEY_PREFIXES) {
    assert.deepEqual(detectSavedTestnetAttempt(fakeStorage([`${prefix}${ACCOUNT}`])), {
      hasSavedAttempt: true,
      unreadable: false,
    });
  }

  const brokenStorage: Pick<Storage, "length" | "key"> = {
    get length(): number {
      throw new Error("SecurityError");
    },
    key(): string | null {
      throw new Error("SecurityError");
    },
  };
  assert.deepEqual(detectSavedTestnetAttempt(brokenStorage), {
    hasSavedAttempt: false,
    unreadable: true,
  });
});

test("error fallback shows saved-attempt warning when an attempt exists and never leaks addresses or stacks", () => {
  const withAttemptHtml = renderToStaticMarkup(
    <ErrorFallbackView
      title="Workspace error"
      savedAttempt={{ hasSavedAttempt: true, unreadable: false }}
      onRetry={() => undefined}
    />,
  );
  assert.match(withAttemptHtml, /Do not pay again before checking it/);
  assert.match(withAttemptHtml, /Try again \(reload view only\)/);
  assert.match(withAttemptHtml, /href="\/status"/);
  assert.ok(!withAttemptHtml.includes(ACCOUNT));

  const withoutAttemptHtml = renderToStaticMarkup(
    <ErrorFallbackView
      title="Workspace error"
      savedAttempt={{ hasSavedAttempt: false, unreadable: false }}
      onRetry={() => undefined}
    />,
  );
  assert.doesNotMatch(withoutAttemptHtml, /Do not pay again before checking it/);
});

test("a crash in one PanelErrorBoundary isolates the failure and leaves sibling panels working", () => {
  const storageWithAttempt = fakeStorage([`${SAVED_ATTEMPT_KEY_PREFIXES[0]}${ACCOUNT}`]);

  // Simulate React catching an error inside Panel A while Panel B stays healthy.
  const crashedPanel = new PanelErrorBoundary({
    panelName: "Testnet balances",
    storage: storageWithAttempt,
    children: <p>Balances content</p>,
  });
  crashedPanel.state = PanelErrorBoundary.getDerivedStateFromError();

  const healthyPanel = new PanelErrorBoundary({
    panelName: "payment verification",
    storage: storageWithAttempt,
    children: <section>Payment verification panel still working</section>,
  });

  const crashedHtml = renderToStaticMarkup(<>{crashedPanel.render()}</>);
  const healthyHtml = renderToStaticMarkup(<>{healthyPanel.render()}</>);

  assert.match(crashedHtml, /The Testnet balances panel could not be displayed/);
  assert.match(crashedHtml, /Other workspace panels remain available/);
  assert.match(crashedHtml, /Do not pay again before checking it/);
  assert.ok(!crashedHtml.includes(ACCOUNT), "must not expose wallet address in fallback");
  assert.match(healthyHtml, /Payment verification panel still working/);
});

test("NotFound page provides useful recovery navigation links", () => {
  const html = renderToStaticMarkup(<NotFound />);
  assert.match(html, /Page not found/);
  assert.match(html, /href="\/app"/);
  assert.match(html, /href="\/status"/);
  assert.match(html, /href="\/docs"/);
  assert.match(html, /href="\/"/);
});

test("service status reader and banner report one service up and the other down cleanly", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/ledgers")) {
      return new Response(
        JSON.stringify({ _embedded: { records: [{ sequence: 900123, closed_at: "2026-12-20T08:59:55Z" }] } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/fee_stats")) {
      return new Response(JSON.stringify({ fee_charged: { p50: "100" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error("RPC unreachable");
  };

  const readStatus = createStellarStatusReader({ fetchImpl: fakeFetch, now: () => NOW });
  const snapshot = await readStatus();
  assert.equal(snapshot.horizon.state, "working");
  assert.equal(snapshot.horizon.latestLedger, 900123);
  assert.equal(snapshot.horizon.typicalFeeStroops, "100");
  assert.equal(snapshot.rpc.state, "unavailable");

  const detailedHtml = renderToStaticMarkup(
    <ServiceStatusBanner variant="detailed" initialSnapshot={snapshot} />,
  );
  assert.match(detailedHtml, /Horizon: working/);
  assert.match(detailedHtml, /#900123/);
  assert.match(detailedHtml, /100 stroops/);
  assert.match(detailedHtml, /Stellar RPC: unavailable/);
  assert.match(detailedHtml, /information only/i);
});

test("service status poller pauses refreshing while the page is hidden and resumes when visible", async () => {
  let hidden = false;
  const listeners = new Set<() => void>();
  const visibility: VisibilitySource = {
    get hidden() {
      return hidden;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };

  const pendingTimers = new Map<number, () => void>();
  let nextTimerId = 1;
  let readCalls = 0;
  const updates: StellarServicesSnapshot[] = [];

  const poller = createServiceStatusPoller({
    visibility,
    intervalMs: 30_000,
    setTimer(fn) {
      const id = nextTimerId;
      nextTimerId += 1;
      pendingTimers.set(id, fn);
      return id;
    },
    clearTimer(id) {
      pendingTimers.delete(id as number);
    },
    readStatus: async () => {
      readCalls += 1;
      return {
        horizon: { service: "Horizon", state: "working", label: "Horizon: working", latestLedger: 100 + readCalls },
        rpc: { service: "Stellar RPC", state: "working", label: "Stellar RPC: working", latestLedger: 100 + readCalls },
        checkedAtIso: new Date(NOW).toISOString(),
      };
    },
    onUpdate: (snap) => updates.push(snap),
  });

  poller.start();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(readCalls, 1);
  assert.equal(pendingTimers.size, 1);

  // Hide the tab -> timer is cancelled and no polling happens while hidden.
  hidden = true;
  for (const l of listeners) l();
  assert.equal(poller.isPaused(), true);
  assert.equal(pendingTimers.size, 0, "must clear scheduled refresh when page becomes hidden");

  // Unhide the tab -> resumes with a fresh read and re-arms timer.
  hidden = false;
  for (const l of listeners) l();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poller.isPaused(), false);
  assert.equal(readCalls, 2);
  assert.equal(updates.length, 2);
  assert.equal(pendingTimers.size, 1);

  poller.stop();
  assert.equal(pendingTimers.size, 0);
});
