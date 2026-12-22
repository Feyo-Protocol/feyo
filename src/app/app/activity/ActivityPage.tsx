"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { WalletConnection } from "@/components/wallet/WalletConnection";
import { FreighterAdapter } from "@/wallet/freighter-adapter";
import type { WalletState } from "@/wallet/types";
import { appendActivity, fetchActivityPage, filterActivity, transactionOperationsUrl, type ActivityCategory, type ActivityList } from "@/lib/stellar/activity";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";

type SearchState = { status: "idle" } | { status: "error"; message: string } | { status: "found"; rows: Array<{ id: string; sentence: string }> };

export default function ActivityPage() {
  const { hideBalances } = usePrivacySettings();
  const [adapter] = useState(() => new FreighterAdapter());
  const [wallet, setWallet] = useState<WalletState>(adapter.getState());
  const [list, setList] = useState<ActivityList | null>(null);
  const [category, setCategory] = useState<ActivityCategory | "all">("all");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [hash, setHash] = useState("");
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  const [listAccount, setListAccount] = useState<string>();
  const [searchAccount, setSearchAccount] = useState<string>();
  const request = useRef<AbortController | null>(null);
  const account = wallet.status === "connected" ? wallet.account?.address : undefined;

  useEffect(() => {
    request.current?.abort();
    if (!account) return;
    const controller = new AbortController();
    request.current = controller;
    void fetchActivityPage(account, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setBusy(false);
      if (!result.ok) setNotice(result.error.message); else { setList(appendActivity(null, result.value)); setListAccount(account); }
    });
    return () => controller.abort();
  }, [account]);

  async function loadMore() {
    if (!account || !list?.nextCursor) return;
    const controller = new AbortController(); request.current?.abort(); request.current = controller; setBusy(true);
    const result = await fetchActivityPage(account, { cursor: list.nextCursor, signal: controller.signal });
    if (controller.signal.aborted) return;
    setBusy(false);
    if (!result.ok) setNotice(result.error.message); else setList(appendActivity(list, result.value));
  }

  async function findHash(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = hash.trim();
    const url = transactionOperationsUrl(value);
    if (!url) { setSearchAccount(account); setSearch({ status: "error", message: "Enter a 64-character lowercase transaction hash." }); return; }
    setSearch({ status: "idle" });
    try {
      const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (response.status === 404) { setSearchAccount(account); setSearch({ status: "error", message: "Testnet Horizon has no transaction with that hash." }); return; }
      if (!response.ok) throw Error(`Testnet Horizon answered with HTTP ${response.status}.`);
      const body = await response.json() as { _embedded?: { records?: unknown[] } };
      const records = body._embedded?.records;
      if (!Array.isArray(records)) throw Error("Horizon returned an unexpected inspector response.");
      const rows = records.map((record) => {
        const value = record && typeof record === "object" ? record as Record<string, unknown> : {};
        return typeof value.type === "string" ? { id: String(value.id ?? "operation"), sentence: `${value.type.replaceAll("_", " ")} operation in transaction ${value.transaction_hash ?? value}` } : null;
      }).filter((row): row is { id: string; sentence: string } => row !== null);
      setSearchAccount(account); setSearch({ status: "found", rows });
    } catch (error: unknown) { setSearchAccount(account); setSearch({ status: "error", message: error instanceof Error ? error.message : "The transaction could not be inspected." }); }
  }

  const rows = filterActivity(list?.rows ?? [], category);
  return <main className="workspace-shell">
    <header className="workspace-nav"><Link href="/app">Payment workspace</Link><span className="network-pill">Stellar Testnet</span></header>
    <section className="workspace-card"><h1>Account activity</h1><p>Read-only operations from Testnet Horizon. Failed and unknown operations stay visible; text from the ledger is displayed as text.</p><WalletConnection adapter={adapter} onStateChange={setWallet} /></section>
    {account && <>
      <section className="workspace-card" aria-labelledby="activity-search-title"><h2 id="activity-search-title">Search by transaction hash</h2><form className="form-row" onSubmit={(event) => void findHash(event)}><input aria-label="Transaction hash" value={hash} onChange={(event) => setHash(event.target.value)} placeholder="64-character lowercase hash" spellCheck={false} /><button type="submit" className="refresh-button">Inspect hash</button></form>{searchAccount === account && search.status === "error" && <p role="alert">{search.message}</p>}{searchAccount === account && search.status === "found" && <div role="status"><p>Inspector result: {search.rows.length} operation(s) returned.</p><ul>{search.rows.map((row) => <li key={row.id}>{row.sentence}</li>)}</ul><Link href={`/app/inspect?hash=${encodeURIComponent(hash.trim())}`}>Open existing transaction inspector view</Link></div>}</section>
      <section className="workspace-card" aria-labelledby="activity-list-title"><div className="card-heading"><div><p className="card-kicker">PUBLIC TESTNET DATA</p><h2 id="activity-list-title">Recent operations</h2></div><label>Filter <select value={category} onChange={(event) => setCategory(event.target.value as ActivityCategory | "all")}><option value="all">All</option><option value="payments">Payments</option><option value="settings">Settings</option><option value="trading">Trading</option><option value="other">Other</option></select></label></div>{listAccount !== account && !notice && <p role="status">Loading activity…</p>}{notice && <p role="alert">{notice}</p>}{listAccount === account && !busy && !notice && rows.length === 0 ? <p>No operations were returned for this account.</p> : null}<ul>{listAccount === account && rows.map((row) => <li key={row.id} data-failed={row.failed}><strong>{row.failed ? "FAILED · " : ""}{row.category}</strong> — {hideBalances && (row.category === "payments" || row.category === "trading") ? "Transaction details hidden by your privacy setting." : row.sentence}<br /><small>{new Date(row.createdAt).toLocaleString()} · <code>{row.transactionHash}</code></small></li>)}</ul>{listAccount === account && list?.nextCursor && <button type="button" className="refresh-button" disabled={busy} onClick={() => void loadMore()}>Load more</button>}{listAccount === account && list?.malformed ? <p className="data-source-note">{list.malformed} malformed Horizon record(s) were not displayed.</p> : null}</section>
    </>}
  </main>;
}
