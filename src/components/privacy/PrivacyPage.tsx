"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { deletePrivacyCategory, PRIVACY_SETTINGS_CHANGED, PRIVACY_STORAGE_CHANGED, readPrivacyStorageSnapshot, type PrivacyStorageCategory, type PrivacyStorageCategoryId, type PrivacyStorageSnapshot } from "../../lib/privacy";
import { usePrivacySettings } from "./PrivacySettings";

function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

function browserLocks() {
  try { return navigator.locks ?? null; } catch { return null; }
}

function emptySnapshot(): PrivacyStorageSnapshot {
  return { available: false, categories: [] };
}

export function PrivacyPage() {
  const { hideBalances, setHideBalances } = usePrivacySettings();
  const [snapshot, setSnapshot] = useState(emptySnapshot);
  const [pending, setPending] = useState<PrivacyStorageCategoryId | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [storageNotice, setStorageNotice] = useState("");

  const refresh = useCallback(() => setSnapshot(readPrivacyStorageSnapshot(browserStorage())), []);
  useEffect(() => {
    queueMicrotask(refresh);
    const update = () => refresh();
    window.addEventListener("storage", update);
    window.addEventListener(PRIVACY_STORAGE_CHANGED, update);
    return () => {
      window.removeEventListener("storage", update);
      window.removeEventListener(PRIVACY_STORAGE_CHANGED, update);
    };
  }, [refresh]);

  async function remove(category: PrivacyStorageCategory) {
    const storage = browserStorage();
    if (!storage) { setMessage("Browser storage is unavailable. Nothing was deleted."); return; }
    setBusy(true);
    setMessage("");
    const result = await deletePrivacyCategory(storage, category.id, browserLocks());
    setBusy(false);
    setPending(null);
    setMessage(result.ok
      ? result.removedKeys === 0 ? "There was no saved data to delete." : `Deleted ${result.removedKeys} saved storage item${result.removedKeys === 1 ? "" : "s"} from this browser.`
      : result.message);
    if (result.ok) {
      window.dispatchEvent(new Event(PRIVACY_STORAGE_CHANGED));
      window.dispatchEvent(new Event(PRIVACY_SETTINGS_CHANGED));
      refresh();
    }
  }

  function changeHideBalances(hidden: boolean) {
    const saved = setHideBalances(hidden);
    setStorageNotice(saved ? "" : "Browser storage is unavailable. This choice applies only until you close this page.");
  }

  return <main className="workspace-shell privacy-page">
    <header className="workspace-nav"><Link className="workspace-brand" href="/app">Payment workspace</Link><span className="network-pill">Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">LOCAL PRIVACY SETTINGS</p><h1>Privacy &amp; saved data</h1><p>Review Feyo data stored in this browser. Nothing here is sent to Feyo’s servers.</p></div></section>

    <section className="workspace-card privacy-setting" aria-labelledby="hide-balances-title">
      <div><h2 id="hide-balances-title">Hide balances and amounts</h2><p>Mask balance and saved-amount displays throughout the workspace, including from screen readers. Exact amounts remain visible on explicit transaction review and signing screens.</p></div>
      <label className="privacy-toggle"><input type="checkbox" checked={hideBalances} onChange={event => changeHideBalances(event.target.checked)} /> Hide balances and amounts</label>
      {storageNotice && <p role="status">{storageNotice}</p>}
    </section>

    <section className="workspace-card" aria-labelledby="saved-data-title">
      <div className="card-heading"><div><p className="card-kicker">THIS BROWSER ONLY</p><h2 id="saved-data-title">Saved data</h2></div></div>
      <p>Counts describe saved records, not transaction totals. Deleting local records cannot reverse a ledger transaction. Signed or unresolved attempts are protected and must be resolved in their original payment tool.</p>
      <p><Link href="/app#backup-settings">Open encrypted backup settings</Link> before deleting data you may want to keep. Backups can contain signed XDR and must be kept private.</p>
      {!snapshot.available && <p role="alert">Browser storage is unavailable. Saved-data counts cannot be read safely.</p>}
      <ul className="privacy-data-list" aria-label="Saved data categories">
        {snapshot.categories.map(category => <PrivacyDataRow key={category.id} category={category} busy={busy} pending={pending === category.id} onStart={() => { setMessage(""); setPending(category.id); }} onCancel={() => setPending(null)} onConfirm={() => void remove(category)} />)}
      </ul>
      <p role="status" aria-live="polite">{message}</p>
    </section>
    <p className="privacy-back-link"><Link href="/app">← Back to the Testnet workspace</Link></p>
  </main>;
}

function PrivacyDataRow({ category, busy, pending, onStart, onCancel, onConfirm }: {
  category: PrivacyStorageCategory;
  busy: boolean;
  pending: boolean;
  onStart: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const protectedCategory = category.protected || category.id === "attempts";
  const countLabel = `${category.count} saved item${category.count === 1 ? "" : "s"}`;
  return <li className="privacy-data-row" data-testid={`privacy-category-${category.id}`}>
    <div className="privacy-data-row__details"><h3>{category.label}</h3><p>{category.description}</p><span className="privacy-data-count">{countLabel}</span></div>
    {pending ? <div className="privacy-confirm" role="group" aria-label={`Confirm deletion of ${category.label}`}>
      <p>{category.id === "preferences" && category.prefixes.includes("feyo.privacy.hide-balances.v1")
        ? "Deleting preferences may show amounts again. Continue?"
        : `Delete ${countLabel} from this browser?`}</p>
      <button type="button" className="refresh-button" disabled={busy} onClick={onConfirm}>Confirm delete</button>
      <button type="button" className="refresh-button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div> : <button type="button" className="refresh-button" disabled={!snapshotCanDelete(category) || busy} onClick={onStart} aria-label={`${protectedCategory ? "Protected:" : "Delete"} ${category.label}`}>
      {protectedCategory ? "Protected" : "Delete"}
    </button>}
    {protectedCategory && <p className="privacy-protected-note">Resolve saved attempts using their payment screen. This page never clears them.</p>}
    {!category.available && <p role="alert">Unavailable</p>}
  </li>;
}

function snapshotCanDelete(category: PrivacyStorageCategory) {
  return category.available && category.count > 0 && !category.protected && category.id !== "unclassified";
}
