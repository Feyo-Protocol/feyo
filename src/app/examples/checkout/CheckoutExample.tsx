"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createCheckoutLink, watchForPossiblePayments, type CheckoutWatchStatus } from "../../../../packages/checkout";

const DESTINATION = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const PAYER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

export default function CheckoutExample() {
  const [status, setStatus] = useState<CheckoutWatchStatus>("waiting");
  const [matchCount, setMatchCount] = useState(0);
  const [watching, setWatching] = useState(false);
  const watcher = useRef<ReturnType<typeof watchForPossiblePayments> | null>(null);
  const request = useMemo(() => createCheckoutLink("https://feyo.app/app", DESTINATION, "12.50", "XLM"), []);

  useEffect(() => () => watcher.current?.stop(), []);

  function startFixtureWatch() {
    watcher.current?.stop();
    if (!request.ok) return;
    setStatus("waiting");
    setMatchCount(0);
    setWatching(true);
    const fixtureFetch: typeof fetch = async () => new Response(JSON.stringify({ _embedded: { records: [{
      id: "987654321", paging_token: "987654321", transaction_hash: "ab".repeat(32),
      transaction_successful: true, type: "payment", from: PAYER, to: DESTINATION,
      amount: "12.5000000", asset_type: "native", created_at: new Date().toISOString(),
    }] } }), { status: 200, headers: { "Content-Type": "application/json" } });
    watcher.current = watchForPossiblePayments(request.request, {
      since: new Date(Date.now() - 10_000), maxDurationMs: 15_000, pollIntervalMs: 5_000,
      fetchImpl: fixtureFetch,
      onStatus: (next) => { setStatus(next); if (next === "expired") setWatching(false); },
      onPossibleMatch: () => setMatchCount((count) => count + 1),
    });
  }

  function stopWatch() {
    watcher.current?.stop();
    watcher.current = null;
    setWatching(false);
  }

  return <main className="workspace-shell checkout-example">
    <header className="workspace-heading"><div><p className="workspace-eyebrow">Example static store · Stellar Testnet</p><h1>Small batch coffee</h1><p>A framework-free checkout flow built with <code>@feyo/testnet-checkout-kit</code>.</p></div><div className="workspace-heading-meta"><span className="meta-label">DEMO MODE</span><strong>Fixture payment</strong><small>No network or wallet required</small></div></header>
    <section className="workspace-card" aria-labelledby="checkout-title">
      <p className="card-kicker">ORDER FC-1042 · TESTNET ONLY</p><h2 id="checkout-title">Checkout</h2>
      <dl><dt>Item</dt><dd>Small batch coffee · 1 bag</dd><dt>Total</dt><dd>12.50 XLM</dd><dt>Recipient</dt><dd><code style={{ overflowWrap: "anywhere" }}>{DESTINATION}</code></dd></dl>
      {request.ok ? <p><a className="refresh-button" href={request.url}>Open reusable Feyo payment request</a></p> : <p role="alert">{request.message}</p>}
      <p>This request has no order reference. A matching payment is only a possible match and does not prove that this order was paid.</p>
      <div className="card-heading"><h3>Payment watch</h3><span className="connection-indicator" data-testid="checkout-status">{status.replaceAll("_", " ")}</span></div>
      {matchCount > 0 && <p role="status">Fixture: {matchCount} possible matching payment{matchCount === 1 ? "" : "s"} detected. Verify the transaction before fulfilling an order.</p>}
      <div className="wallet-actions">
        <button className="wallet-button wallet-button-primary" type="button" onClick={startFixtureWatch} disabled={!request.ok || watching}>Start fixture watch</button>
        <button className="refresh-button" type="button" onClick={stopWatch} disabled={!watching}>Stop watch</button>
      </div>
      <p className="wallet-description">This demo injects a fixture into the same read-only watcher API. The kit never holds keys, signs or submits transactions. A real integration must verify each exact transaction and operation on Testnet before fulfilling an order.</p>
    </section>
  </main>;
}
