"use client";
import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { contactKey, parseContacts, type Contact } from "@/lib/payments/contacts";
import { isValidStellarPublicKey } from "@/lib/stellar/address";
import { fetchTestnetAccountBalances, type StellarAssetBalance } from "@/lib/stellar/account-balances";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { parsePaymentRequestFragment } from "@/lib/payments/request";
import { parseReceiptFragment } from "@/lib/payments/receipt-link";
import "./workspace-menu.css";

type IconName = "home" | "layers" | "split" | "link" | "file" | "download" | "store" | "user" | "heart" | "check" | "search" | "share" | "pulse" | "clock" | "coins" | "users" | "eye" | "shield" | "book" | "menu";
const ICONS: Record<IconName, string> = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  layers: "m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
  split: "M6 3v6a6 6 0 0 0 6 6 6 6 0 0 0 6-6V3M12 15v6",
  link: "M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1",
  file: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 13h6M9 17h6",
  download: "M12 3v12m0 0-4-4m4 4 4-4M4 17v3h16v-3",
  store: "M4 9h16l-1-5H5zM5 9v11h14V9M9 20v-6h6v6",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 9a8 8 0 0 1 16 0",
  heart: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10Z",
  check: "M9 12l2 2 4-4M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 5 5",
  share: "M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M12 3v12M8 7l4-4 4 4",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v4l3 2",
  coins: "M9 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM15.5 9.5a6 6 0 1 1-6 6",
  users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14a6 6 0 0 1 4 7",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  shield: "M12 21s8-3.5 8-10V5l-8-2-8 2v6c0 6.5 8 10 8 10Z",
  book: "M4 4h6a3 3 0 0 1 2 1 3 3 0 0 1 2-1h6v15h-6a2 2 0 0 0-2 2 2 2 0 0 0-2-2H4z",
  menu: "M4 7h16M4 12h16M4 17h16",
};
export function Icon({ name }: { name: IconName }) {
  return <svg className="app-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name]} /></svg>;
}
/** Drafts live in memory; leaving the workspace with one open asks first. */
function confirmLeave(event: React.MouseEvent) {
  if (document.documentElement.dataset.feyoUnsaved !== "true") return;
  if (!window.confirm("You have a payment draft that is not saved. Leave this page and lose it?")) event.preventDefault();
}

const pages: { group: string; name: string; path: string; icon: IconName; hint: string }[] = [
  { group: "Home", name: "Payment workspace", path: "/app", icon: "home", hint: "Wallet, balances and new payments" },
  { group: "Pay", name: "Batch payouts", path: "/app/batch", icon: "layers", hint: "Pay many people from a CSV" },
  { group: "Pay", name: "Split bill", path: "/app/split", icon: "split", hint: "One request link per person" },
  { group: "Get paid", name: "Payment requests", path: "/app/requests", icon: "link", hint: "Links and QR codes for an amount" },
  { group: "Get paid", name: "Invoices", path: "/app/invoice", icon: "file", hint: "Line items customers can print" },
  { group: "Get paid", name: "Receive", path: "/app/receive", icon: "download", hint: "Your address and QR code" },
  { group: "Get paid", name: "Sales counter", path: "/app/counter", icon: "store", hint: "Fast checkout for a stall" },
  { group: "Get paid", name: "Pay me profile", path: "/app/pay-me", icon: "user", hint: "A public page to get paid" },
  { group: "Get paid", name: "Donations", path: "/app/donate", icon: "heart", hint: "Accept any amount" },
  { group: "Check", name: "Receipt verification", path: "/app/receipt", icon: "check", hint: "Check receipt links on the ledger" },
  { group: "Check", name: "Transaction inspector", path: "/app/inspect", icon: "search", hint: "Explain any transaction" },
  { group: "Check", name: "Open shared link", path: "/app/share", icon: "share", hint: "Review a link someone sent you" },
  { group: "Check", name: "Service status", path: "/app/status", icon: "pulse", hint: "Is Stellar Testnet working?" },
  { group: "Account", name: "Activity", path: "/app/activity", icon: "clock", hint: "Your history in plain words" },
  { group: "Account", name: "Assets", path: "/app/assets", icon: "coins", hint: "Issuers, offers and order books" },
  { group: "Account", name: "Saved recipients", path: "/app/recipients", icon: "users", hint: "People you pay often" },
  { group: "Account", name: "Watch accounts", path: "/app/watch", icon: "eye", hint: "Follow accounts without a wallet" },
  { group: "Account", name: "Privacy and saved data", path: "/app/privacy", icon: "shield", hint: "Hide amounts, export, delete" },
  ...(process.env.NODE_ENV === "production" ? [] : [{ group: "Check", name: "Development gallery", path: "/app/gallery", icon: "layers" as IconName, hint: "Component states" }]),
];
const groups = ["Home", "Pay", "Get paid", "Check", "Account"];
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
  const [open, setOpen] = useState(false);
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
  return <aside className="app-sidebar" data-open={open ? "true" : undefined}>
    <div className="app-sidebar-head">
      <Link className="feyo-menu-brand" href="/"><span aria-hidden="true">f</span> feyo</Link>
      <span className="feyo-menu-network" title="Stellar Testnet: test assets have no monetary value"><i aria-hidden="true" /> Testnet</span>
      <button type="button" className="app-sidebar-toggle" aria-expanded={open} aria-controls="app-sidebar-nav" onClick={() => setOpen(value => !value)}><Icon name="menu" /><span className="sr-only">Menu</span></button>
    </div>
    <button ref={trigger} type="button" className="feyo-menu-search" onClick={show}><Icon name="search" /><span>Quick search</span> <kbd aria-hidden="true">Ctrl K</kbd></button>
    <nav className="feyo-menu" id="app-sidebar-nav" aria-label="Workspace menu">
      {groups.map(group => <section key={group}>{group !== "Home" && <p className="app-sidebar-label">{group}</p>}<ul>{pages.filter(p => p.group === group).map(p =>
        <li key={p.path}><Link href={p.path} aria-current={path === p.path ? "page" : undefined} onClick={(event) => { confirmLeave(event); if (!event.defaultPrevented) setOpen(false); }}><Icon name={p.icon} /><span>{p.group === "Home" ? "Home" : p.name}</span></Link></li>)}</ul></section>)}
    </nav>
    <div className="app-sidebar-foot"><Link href="/docs"><Icon name="book" /><span>Documentation</span></Link><p>Stellar Testnet only. Test assets have no monetary value.</p></div>
    <dialog ref={dialog} aria-labelledby="feyo-search-title" onClose={() => { lookupSequence.current++; setLookup(null); setQuery(""); trigger.current?.focus(); }}>
      <h2 id="feyo-search-title">Quick search</h2><p>Search stays in this browser.</p>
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
        {matches.map(p => <li key={p.path} className="feyo-search-page"><Link href={p.path} onClick={(event) => { confirmLeave(event); if (!event.defaultPrevented) dialog.current?.close(); }}><Icon name={p.icon} /><span><b>{p.name}</b><small>{p.hint}</small></span></Link></li>)}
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
  </aside>;
}
