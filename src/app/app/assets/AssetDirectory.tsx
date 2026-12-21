"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { AssetDomainCheck } from "@/components/payment/AssetDomainCheck";
import { readIssuerDetails, searchTestnetAssets, type LedgerAsset } from "@/lib/stellar/asset-search";

function flag(value: boolean | null) {
  return value === null ? "Unavailable" : value ? "Yes" : "No";
}

function AssetDetails({ asset }: { asset: LedgerAsset }) {
  const [details, setDetails] = useState<Awaited<ReturnType<typeof readIssuerDetails>>>();
  useEffect(() => {
    const controller = new AbortController();
    void readIssuerDetails(asset.issuer, controller.signal).then((value) => {
      if (!controller.signal.aborted) setDetails(value);
    });
    return () => controller.abort();
  }, [asset.issuer]);
  return <article className="workspace-card">
    <h3>{asset.code}</h3>
    <p style={{ overflowWrap: "anywhere" }}><code>{asset.issuer}</code></p>
    <dl>
      <dt>Accounts with trustlines</dt><dd>{asset.accounts ?? "Unavailable"}</dd>
      <dt>Issuer approval required</dt><dd>{flag(asset.approvalRequired)}</dd>
      <dt>Issuer can freeze balances</dt><dd>{flag(asset.canFreeze)}</dd>
      <dt>Issuer flags are immutable</dt><dd>{flag(asset.immutableFlags)}</dd>
      <dt>Issuer home domain</dt><dd>{details ? details.domain ?? "Unavailable" : "Loading…"}</dd>
      <dt>Earliest transaction Horizon reports</dt><dd>{details ? details.firstTransaction ?? "Unavailable" : "Loading…"}</dd>
      <dt>Ability to issue more</dt><dd>{details ? details.issuance ?? "Unavailable" : "Loading…"}</dd>
    </dl>
    <AssetDomainCheck code={asset.code} issuer={asset.issuer} />
    {asset.code.toUpperCase() !== "XLM" && <Link href={{ pathname: "/app/requests", query: { code: asset.code, issuer: asset.issuer } }}>Create a payment request for this asset</Link>}
  </article>;
}

export default function AssetDirectory() {
  const [query, setQuery] = useState({ code: "", issuer: "" });
  const [searched, setSearched] = useState<typeof query>();
  const [assets, setAssets] = useState<LedgerAsset[]>([]);
  const [next, setNext] = useState<string>();
  const [notice, setNotice] = useState("");
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function load(search: typeof query, cursor?: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice("");
    setReadFailed(false);
    if (!cursor) {
      setSearched(search);
      setAssets([]);
      setNext(undefined);
      setSelected([]);
    }
    const result = await searchTestnetAssets(search.code, search.issuer || undefined, cursor, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (!result.ok) { setNotice(result.message); setReadFailed(/Horizon|unavailable/.test(result.message)); return; }
    setAssets((previous) => [...new Map([...previous, ...result.assets].map(asset => [asset.issuer, asset])).values()]);
    setNext(result.next);
    if (!cursor && result.assets.length === 0) setNotice("No Testnet assets match this search.");
  }

  return <main className="workspace-shell">
    <header className="workspace-nav"><Link href="/app">Payment workspace</Link><span className="network-pill">Stellar Testnet</span></header>
    <section className="workspace-card">
      <h1>Explore Testnet assets</h1>
      <p>Look up an exact code and compare issuers. Results follow Horizon’s ascending asset order. A matching code or domain does not establish trust.</p>
      <form className="draft-form" onSubmit={(event) => {
        event.preventDefault();
        void load({ code: query.code.trim(), issuer: query.issuer.trim() });
      }}>
        <label htmlFor="asset-search-code">Exact asset code</label>
        <input id="asset-search-code" value={query.code} onChange={(event) => setQuery({ ...query, code: event.target.value })} />
        <label htmlFor="asset-search-issuer">Issuer G-address (optional)</label>
        <input id="asset-search-issuer" value={query.issuer} onChange={(event) => setQuery({ ...query, issuer: event.target.value })} />
        <button type="submit" className="refresh-button">Search Testnet assets</button>
      </form>
      <p role="status">{busy ? "Searching Testnet Horizon…" : notice || (searched && assets.length > 0
        ? `${next ? "At least " : ""}${assets.length} ${assets.length === 1 ? "issuer" : "issuers"} for ${searched.code}${searched.issuer ? " matching the issuer filter" : ""}.` : "")}</p>
      {readFailed && <StatusLink />}
      {assets.length > 0 && <ul>{assets.map(asset => <li key={asset.issuer}>
        <label style={{ overflowWrap: "anywhere" }}>
          <input type="checkbox" checked={selected.includes(asset.issuer)}
            disabled={selected.length === 3 && !selected.includes(asset.issuer)}
            onChange={event => setSelected(previous => event.target.checked
              ? [...previous, asset.issuer] : previous.filter(value => value !== asset.issuer))} />
          {asset.code} <code>{asset.issuer}</code> · {asset.accounts ?? "Unavailable"} accounts · Can freeze: {flag(asset.canFreeze)}
        </label>
      </li>)}</ul>}
      {next && searched && <button type="button" className="refresh-button" disabled={busy} onClick={() => void load(searched, next)}>Load more issuers</button>}
    </section>
    {selected.length > 0 && <section aria-label="Selected issuer details">
      <h2>{selected.length === 1 ? "Issuer details" : "Compare issuers"}</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(17rem, 100%), 1fr))", gap: "1rem" }}>
        {assets.filter(asset => selected.includes(asset.issuer)).map(asset => <PanelBoundary key={asset.issuer} title="Issuer details"><AssetDetails asset={asset} /></PanelBoundary>)}
      </div>
    </section>}
  </main>;
}
