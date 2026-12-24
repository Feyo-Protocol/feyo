"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { contactKey, parseContacts, type Contact } from "@/lib/payments/contacts";
import { isValidStellarPublicKey } from "@/lib/stellar/address";
import { fetchTestnetAccountBalances, type StellarAssetBalance } from "@/lib/stellar/account-balances";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { parsePaymentRequestFragment } from "@/lib/payments/request";
import { parseReceiptFragment } from "@/lib/payments/receipt-link";
import "./workspace-menu.css";

const pages = [
  { group: "Pay", name: "Payment workspace", path: "/app" },
  { group: "Pay", name: "Batch payouts", path: "/app/batch" },
  { group: "Pay", name: "Split bill", path: "/app/split" },
  { group: "Get paid", name: "Payment requests", path: "/app/requests" },
  { group: "Get paid", name: "Pay me profile", path: "/app/pay-me" },
  { group: "Get paid", name: "Sales counter", path: "/app/counter" },
  { group: "Get paid", name: "Receive", path: "/app/receive" },
  { group: "Get paid", name: "Invoices", path: "/app/invoice" },
  { group: "Get paid", name: "Donations", path: "/app/donate" },
  { group: "Check", name: "Transaction inspector", path: "/app/inspect" },
  { group: "Check", name: "Receipt verification", path: "/app/receipt" },
  { group: "Check", name: "Open shared link", path: "/app/share" },
  { group: "Check", name: "Service status", path: "/app/status" },
  { group: "Account", name: "Activity", path: "/app/activity" },
  { group: "Account", name: "Assets", path: "/app/assets" },
  { group: "Account", name: "Saved recipients", path: "/app/recipients" },
  { group: "Account", name: "Watch accounts", path: "/app/watch" },
  { group: "Account", name: "Privacy and saved data", path: "/app/privacy" },
  ...(process.env.NODE_ENV === "production" ? [] : [{ group: "Check", name: "Development gallery", path: "/app/gallery" }]),
];
const groups = ["Pay", "Get paid", "Check", "Account"];
function secret(value: string): boolean {
  if (/(?:^|[^A-Z2-7])S[A-Z2-7]{55}(?:$|[^A-Z2-7])/i.test(value)) return true;
  const words = value.trim().split(/\s+/);
  return (words.length === 12 || words.length === 24) && words.every(w => /^[a-z]{3,8}$/i.test(w));
}
function requestLink(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.origin !== "https://feyo-silk.vercel.app" || url.search || url.username || url.password) return null;
    if (url.pathname === "/app/requests" && parsePaymentRequestFragment(url.hash).ok) return url.pathname + url.hash;
    if (url.pathname === "/app/receipt" && parseReceiptFragment(url.hash)) return url.pathname + url.hash;
    return null;
  } catch { return null; }
}
export default function WorkspaceMenu() {
  const path = usePathname(), dialog = useRef<HTMLDialogElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState(""), [contacts, setContacts] = useState<Contact[]>([]), [warning, setWarning] = useState("");
  const [lookup, setLookup] = useState<{ address: string; balances?: StellarAssetBalance[]; message?: string; incomplete?: boolean } | null>(null);
  const lookupSequence = useRef(0);
  function show() {
    try { setContacts(parseContacts(localStorage.getItem(contactKey))); } catch { setContacts([]); }
    lookupSequence.current++; setLookup(null); setQuery(""); setWarning(""); dialog.current?.showModal();
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" &&
          !(target?.closest("input, textarea, select, [contenteditable=true]"))) {
        event.preventDefault(); if (!dialog.current?.open) show();
      }
    };
    addEventListener("keydown", keydown);
    return () => removeEventListener("keydown", keydown);
  }, []);
  const term = query.trim().toLowerCase();
  const matches = pages.filter(p => !term || (p.name + " " + p.group).toLowerCase().includes(term));
  const people = term ? contacts.filter(p => (p.label + " " + p.address).toLowerCase().includes(term)) : [];
  const hash = /^[a-f0-9]{64}$/i.test(query.trim()) ? query.trim().toLowerCase() : null;
  const address = isValidStellarPublicKey(query.trim()) ? query.trim() : null;
  const link = query.trim() ? requestLink(query.trim()) : null;
  async function lookupAddress(value: string) {
    const seq = ++lookupSequence.current;
    setLookup({ address: value, message: "Loading Testnet account…" });
    try {
      const result = await fetchTestnetAccountBalances(value);
      if (seq !== lookupSequence.current) return;
      if (!result.ok) { setLookup({ address: value, message: result.error.message }); return; }
      setLookup({ address: value, balances: result.value.balances,
        incomplete: result.value.observation?.provider !== "Horizon" || result.value.omittedPoolShares > 0 });
    } catch {
      if (seq === lookupSequence.current) setLookup({ address: value, message: "Could not load this Testnet account." });
    }
  }
  const external = { target: "_blank", rel: "noopener noreferrer" } as const;
  return <nav className="feyo-menu" aria-label="Workspace menu">
    <Link className="feyo-menu-brand" href="/"><span aria-hidden="true">f</span> feyo</Link>
    <details className="feyo-menu-pages"><summary>Workspace pages</summary><div className="feyo-menu-list">
      <p className="feyo-menu-note">Pages open in a new tab, so an active draft or wallet request stays open.</p>
      <div className="feyo-menu-groups">{groups.map(group => <section key={group}><strong>{group}</strong><ul>{pages.filter(p => p.group === group).map(p =>
        <li key={p.path}><a href={p.path} aria-current={path === p.path ? "page" : undefined} {...external}>{p.name}{path === p.path ? " (current)" : ""}</a></li>)}</ul></section>)}</div>
    </div></details>
    <button ref={trigger} type="button" className="feyo-menu-search" onClick={show}>Quick search <kbd aria-hidden="true">Ctrl K</kbd></button>
    <span className="feyo-menu-network"><i aria-hidden="true" /> Stellar Testnet</span>
    <dialog ref={dialog} aria-labelledby="feyo-search-title" onClose={() => { lookupSequence.current++; setLookup(null); setQuery(""); trigger.current?.focus(); }}>
      <h2 id="feyo-search-title">Quick search</h2><p>Search stays in this browser. Links open in a new tab.</p>
      <label htmlFor="feyo-quick-search">Pages, saved recipients or public Testnet data</label>
      <input id="feyo-quick-search" autoComplete="off" spellCheck={false} value={query} onChange={event => {
        const value = event.target.value;
        lookupSequence.current++; setLookup(null);
        if (secret(value)) { setQuery(""); setWarning("Secret-like input was cleared. Never share a secret key or recovery phrase."); }
        else { setQuery(value.slice(0, 2048)); setWarning(""); }
      }} />
      {warning && <p role="alert">{warning}</p>}
      <ul>{hash && <li><a href={"/app/inspect?hash=" + hash} {...external}>Look up transaction {hash}</a></li>}
        {link && <li><a href={link} {...external}>Open Feyo link for review</a></li>}
        {address && <li>Public address: <code>{address}</code> <button type="button" onClick={() => void lookupAddress(address)}>Look up on Testnet</button> <button type="button" onClick={() => void navigator.clipboard.writeText(address).catch(() => setWarning("Could not copy address."))}>Copy address</button></li>}
        {people.map(person => <li key={person.address}>{person.label}: <code>{person.address}</code> <button type="button" onClick={() => void lookupAddress(person.address)}>Look up on Testnet</button> <button type="button" onClick={() => void navigator.clipboard.writeText(person.address).catch(() => setWarning("Could not copy address."))}>Copy address</button></li>)}
        {matches.map(p => <li key={p.path}><a href={p.path} {...external}>{p.name}</a></li>)}
      </ul>
      {lookup && <section aria-label="Testnet account lookup"><h3>Testnet account</h3><p>{lookup.address}</p>
        {lookup.message && <p role="status">{lookup.message}</p>}
        {lookup.incomplete && <p>The provider omitted some asset balances; this list is incomplete.</p>}
        {lookup.balances && <ul>{lookup.balances.map(b => <li key={b.kind === "native" ? "native" : b.code + ":" + b.issuer}>
          <SensitiveAmount value={b.balance} unit={b.code} />{b.kind === "issued" ? " · issuer " + b.issuer : ""}</li>)}</ul>}
        <p>Account existence does not mean it is safe. The lookup contacts Stellar Testnet Horizon or RPC only after you choose it.</p>
      </section>}
      {!matches.length && !people.length && !hash && !address && !link && <p role="status">No matching pages or recipients.</p>}
      <button type="button" className="feyo-menu-close" onClick={() => dialog.current?.close()}>Close search</button>
    </dialog>
  </nav>;
}
