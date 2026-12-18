"use client";

import { useEffect, useRef, useState } from "react";
import { evaluateClaimCondition, fetchTestnetClaimableBalances, type ClaimableBalance } from "@/lib/stellar/claimable-balances";

export function ClaimableBalances({ address }: { address?: string }) {
  const [rows, setRows] = useState<ClaimableBalance[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    setRows([]); setCursor(null); setMessage(""); setLoading(false);
    return () => { generation.current++; };
  }, [address]);
  async function load(next: string | null) {
    if (!address || loading) return;
    const current = ++generation.current;
    setLoading(true); setMessage("");
    const result = await fetchTestnetClaimableBalances(address, next ? { cursor: next } : {});
    if (generation.current !== current) return;
    setLoading(false);
    if (!result.ok) { setMessage(result.error); return; }
    setRows(before => {
      const known = new Set(next ? before.map(item => item.id) : []);
      return [...(next ? before : []), ...result.value.balances.filter(item => !known.has(item.id))];
    });
    setCursor(result.value.nextCursor);
    if (!result.value.balances.length) setMessage("No more claimable balances were reported for this Testnet account.");
  }
  return <section className="workspace-card" aria-label="Claimable balances">
    <div className="card-heading"><div><p className="card-kicker">CLAIMABLE BALANCES</p><h2>Funds awaiting a claim</h2></div></div>
    <p>Read-only preview from Stellar Testnet Horizon. A claim is not initiated, signed or submitted by this panel.</p>
    {!address ? <p>Connect a Testnet wallet to look up its claimable balances.</p> : <>
      <button type="button" className="refresh-button" disabled={loading} onClick={() => void load(null)}>
        {loading ? "Loading…" : "Check claimable balances"}
      </button>
      {rows.map(row => {
        const status = evaluateClaimCondition(row.condition, row.createdAt, BigInt(Math.floor(Date.now() / 1000)));
        return <article key={row.id} style={{ borderTop: "1px solid #ddd", padding: "12px 0", overflowWrap: "anywhere" }}>
          <strong>{row.amount} {row.asset.code}</strong>
          <p>Asset issuer: {row.asset.issuer ?? "Native XLM"}</p>
          <p>Balance ID: <code>{row.id}</code></p>
          <p>Sponsor: <code>{row.sponsor}</code></p>
          <p>Condition: <strong>{status.state === "can_claim_now" ? "Can claim now (as of this second)" :
            status.state === "can_claim_from" ? "Can claim from Unix second " + status.timestamp :
            status.state === "expired" ? "Expired or currently impossible" : "Not supported"}</strong></p>
          <p>Claiming is not yet enabled. Unknown issued assets may be spam; do not add trustlines to claim them.</p>
        </article>;
      })}
      {cursor && <button type="button" className="refresh-button" disabled={loading} onClick={() => void load(cursor)}>Load more</button>}
      {message && <p role="status">{message}</p>}
    </>}
  </section>;
}
