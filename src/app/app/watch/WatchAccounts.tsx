"use client";

import { useEffect, useRef, useState } from "react";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { fetchTestnetAccountBalances, parseTestnetAccountBalances, type StellarAssetBalance } from "@/lib/stellar/account-balances";
import { isValidStellarPublicKey } from "@/lib/stellar/address";
import { compareWatchBalances, type WatchBalance } from "@/lib/stellar/watch-balances";
import { validWatchedAccounts, watchedAccountsKey, type WatchedAccount } from "@/lib/stellar/watched-accounts";

const snapshotKey = "feyo.testnet.watch-snapshot.v1";
type Entry = { address: string; balances?: StellarAssetBalance[]; error?: string; incomplete?: boolean };

function readList(): WatchedAccount[] {
  const value = localStorage.getItem(watchedAccountsKey);
  if (value === null) return [];
  if (!validWatchedAccounts(value)) throw new Error("Saved watch list is invalid. Restore a backup before changing it.");
  return JSON.parse(value) as WatchedAccount[];
}
function previousSnapshot(accounts: WatchedAccount[]): StellarAssetBalance[][] | null {
  try {
    const raw = localStorage.getItem(snapshotKey);
    if (!raw || raw.length > 200_000) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== accounts.length) return null;
    const balances: StellarAssetBalance[][] = [];
    for (const account of accounts) {
      const item = parsed.find((p: { address?: unknown }) => p?.address === account.address);
      const result = parseTestnetAccountBalances({ account_id: item?.address, balances: item?.balances }, account.address);
      if (!result.ok) return null;
      balances.push(result.value.balances);
    }
    return balances;
  } catch { return null; }
}
function horizonBalances(items: StellarAssetBalance[]) {
  return items.map((b) => b.kind === "native" ? { asset_type: "native", balance: b.balance } :
    { asset_type: b.assetType, asset_code: b.code, asset_issuer: b.issuer, balance: b.balance });
}
export default function WatchAccounts() {
  const [accounts, setAccounts] = useState<WatchedAccount[]>([]);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [totals, setTotals] = useState<WatchBalance[]>([]);
  const [message, setMessage] = useState("");
  const [incomplete, setIncomplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const seq = useRef(0);
  const storedVersion = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      try { storedVersion.current = localStorage.getItem(watchedAccountsKey); setAccounts(readList()); }
      catch (e) { setStorageError(true); setMessage((e as Error).message); }
    });
    return () => { active = false; seq.current++; };
  }, []);
  function save(next: WatchedAccount[]) {
    if (storageError) { setMessage("Restore or repair the saved list before making changes."); return; }
    const raw = JSON.stringify(next);
    if (!validWatchedAccounts(raw)) { setMessage("Use unique public G-addresses and names of 1–80 characters; maximum 10 accounts."); return; }
    try {
      if (localStorage.getItem(watchedAccountsKey) !== storedVersion.current) {
        setMessage("The saved list changed in another tab. Reload before editing."); return;
      }
      localStorage.setItem(watchedAccountsKey, raw);
      storedVersion.current = raw;
      seq.current++; setAccounts(next); setEntries([]); setTotals([]); setHasPrevious(false); setIncomplete(false); setBusy(false); setMessage("");
    } catch { setMessage("Could not save this list in your browser."); }
  }
  async function refresh() {
    const id = ++seq.current;
    const current = [...accounts];
    setBusy(true); setMessage("");
    const result: Entry[] = [];
    for (let offset = 0; offset < current.length; offset += 3) {
      const batch = await Promise.all(current.slice(offset, offset + 3).map(async (item): Promise<Entry> => {
        try {
          const data = await fetchTestnetAccountBalances(item.address);
          if (!data.ok) return { address: item.address, error: data.error.message };
          return { address: item.address, balances: data.value.balances,
            incomplete: data.value.observation?.provider !== "Horizon" || data.value.omittedPoolShares > 0 };
        } catch {
          return { address: item.address, error: "Could not load this account. Try again." };
        }
      }));
      result.push(...batch);
    }
    if (seq.current !== id) return;
    try {
      if (localStorage.getItem(watchedAccountsKey) !== storedVersion.current) {
        setBusy(false); setMessage("The saved list changed in another tab. Reload before refreshing."); return;
      }
    } catch {
      setBusy(false); setMessage("Could not read the saved list in this browser."); return;
    }
    const partial = result.some((item) => !!item.error || item.incomplete);
    const old = previousSnapshot(current);
    const actual = result.flatMap((item) => item.balances ? [item.balances] : []);
    setEntries(result); setIncomplete(partial); setHasPrevious(!partial && old !== null);
    // A partial result cannot establish an accurate change or replace a complete snapshot.
    setTotals(compareWatchBalances(actual, !partial && old ? old : actual));
    if (!partial && current.length) {
      try {
        localStorage.setItem(snapshotKey, JSON.stringify(result.map((item) => ({ address: item.address, balances: horizonBalances(item.balances ?? []) }))));
      } catch { setMessage("Balances loaded, but the snapshot could not be saved."); }
    }
    setBusy(false);
  }
  return <section>
    <form onSubmit={(event) => { event.preventDefault(); if (!isValidStellarPublicKey(address)) { setMessage("Enter a valid public Stellar G-address."); return; } save([...accounts, { name: name.trim(), address }]); setName(""); setAddress(""); }}>
      <label>Name <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required /></label>
      <label>Public address <input value={address} onChange={(e) => setAddress(e.target.value)} required /></label>
      <button disabled={storageError || accounts.length >= 10}>Add view-only account</button>
    </form>
    {message && <p role="alert">{message}</p>}
    <ul>{accounts.map((item) => {
      const result = entries.find((e) => e.address === item.address);
      return <li key={item.address}><label>Name <input value={item.name} maxLength={80} onChange={(event) => {
        const updated = accounts.map((a) => a.address === item.address ? { ...a, name: event.target.value } : a);
        setAccounts(updated);
      }} onBlur={() => save(accounts)} /></label>
        <p>View only: {item.address}</p>
        {result?.error && <p role="alert">{result.error}</p>}
        {result?.incomplete && <p>Some balances may be omitted by the provider.</p>}
        {result?.balances && <ul>{result.balances.map((b) => <li key={b.kind === "native" ? "XLM" : b.code + b.issuer}><SensitiveAmount value={b.balance} unit={b.code} />{b.kind === "issued" ? ` · issuer ${b.issuer}` : ""}</li>)}</ul>}
        <button type="button" onClick={() => save(accounts.filter((a) => a.address !== item.address))}>Remove</button>
      </li>;
    })}</ul>
    <button type="button" onClick={refresh} disabled={busy || !accounts.length}>{busy ? "Loading…" : "Refresh Testnet balances"}</button>
    {entries.length > 0 && <div><h2>Combined balances {incomplete && "— incomplete"}</h2>
      {incomplete && <p>One or more accounts or assets could not be loaded. Changes are unavailable.</p>}
      {!incomplete && !hasPrevious && <p>No matching previous snapshot; changes will be available on the next refresh.</p>}
      <ul>{totals.map((total) => <li key={total.asset}>{total.asset}: <SensitiveAmount value={total.current} />{!incomplete && hasPrevious && <> (change: <SensitiveAmount value={total.change} />)</>}</li>)}</ul></div>}
  </section>;
}
