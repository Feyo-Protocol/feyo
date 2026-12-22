"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { calculateInvoiceTotal, invoiceFragment, invoicePaymentPath, parseInvoiceFragment, type Invoice, type InvoiceItem } from "@/lib/payments/invoice";
import "./invoice.css";

const empty = (): InvoiceItem => ({ description: "", quantity: "1", price: "" });
export default function InvoicePage() {
  const [seller, setSeller] = useState("");
  const [customer, setCustomer] = useState("");
  const [number, setNumber] = useState("");
  const [due, setDue] = useState("");
  const [recipient, setRecipient] = useState("");
  const [items, setItems] = useState<InvoiceItem[]>([empty()]);
  const [link, setLink] = useState("");
  const [opened, setOpened] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const hash = window.location.hash;
      setLoading(true); setOpened(null); setError("");
      if (hash) {
        try { const result = await parseInvoiceFragment(hash); if (active) setOpened(result); }
        catch (e) { if (active) setError((e as Error).message); }
      }
      if (active) setLoading(false);
    };
    void load();
    window.addEventListener("hashchange", load);
    return () => { active = false; generation.current++; window.removeEventListener("hashchange", load); };
  }, []);
  function update(index: number, field: keyof InvoiceItem, value: string) {
    setLink(""); setItems(items.map((item, i) => i === index ? { ...item, [field]: value } : item));
  }
  async function generate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLink(""); setError("");
    const current = ++generation.current;
    try {
      const invoice: Invoice = { version: 1, seller, customer, number, due, recipient, items, total: calculateInvoiceTotal(items) };
      const fragment = await invoiceFragment(invoice);
      if (generation.current === current) setLink(window.location.origin + "/app/invoice" + fragment);
    } catch (e) { if (generation.current === current) setError((e as Error).message); }
  }
  if (loading) return <main className="workspace-shell"><p role="status">Loading invoice…</p></main>;
  if (opened) return <main className="workspace-shell invoice-print">
    <nav className="invoice-actions"><Link href="/app">Workspace</Link> · <Link href="/app/invoice">Create invoice</Link></nav>
    <h1>Testnet invoice {opened.number}</h1><p>Seller: {opened.seller}</p><p>Customer: {opened.customer}</p>
    <p>Due: {opened.due}</p><p>Recipient: {opened.recipient}</p>
    <table><thead><tr><th>Description</th><th>Quantity</th><th>Unit price (XLM)</th></tr></thead>
      <tbody>{opened.items.map((item, i) => <tr key={i}><td>{item.description}</td><td>{item.quantity}</td><td>{item.price}</td></tr>)}</tbody></table>
    <p><strong>Total: {opened.total} XLM</strong></p>
    <p>This invoice is not proof of payment. Verify the recipient through a trusted channel. Testnet assets have no monetary value.</p>
    <div className="invoice-actions"><Link href={invoicePaymentPath(opened)}>Review payment</Link> <button type="button" onClick={() => window.print()}>Print invoice</button></div>
  </main>;
  if (error && typeof window !== "undefined" && window.location.hash) return <main className="workspace-shell"><h1>Cannot open invoice</h1><p role="alert">{error}</p><Link href="/app/invoice">Create invoice</Link></main>;
  return <main className="workspace-shell invoice-print">
    <nav><Link href="/app">Workspace</Link></nav><h1>Create a Testnet invoice</h1>
    <p>Anyone with the link can read its contents. It does not verify the seller or prove payment.</p>
    <form className="draft-form" onChange={() => { generation.current++; setLink(""); }} onSubmit={(e) => void generate(e)}>
      <label>Seller <input value={seller} maxLength={100} onChange={e => { setLink(""); setSeller(e.target.value); }} required /></label>
      <label>Customer <input value={customer} maxLength={100} onChange={e => { setLink(""); setCustomer(e.target.value); }} required /></label>
      <label>Invoice number <input value={number} maxLength={40} onChange={e => { setLink(""); setNumber(e.target.value); }} required /></label>
      <label>Due date <input type="date" value={due} onChange={e => { setLink(""); setDue(e.target.value); }} required /></label>
      <label>Recipient Stellar address <input value={recipient} onChange={e => { setLink(""); setRecipient(e.target.value); }} required /></label>
      {items.map((item, index) => <fieldset key={index}><legend>Item {index + 1}</legend>
        <label>Description <input value={item.description} maxLength={120} onChange={e => update(index, "description", e.target.value)} required /></label>
        <label>Quantity <input inputMode="decimal" value={item.quantity} onChange={e => update(index, "quantity", e.target.value)} required /></label>
        <label>Unit price (XLM) <input inputMode="decimal" value={item.price} onChange={e => update(index, "price", e.target.value)} required /></label>
        <button type="button" disabled={items.length === 1} onClick={() => { generation.current++; setLink(""); setItems(items.filter((_, i) => i !== index)); }}>Remove item</button>
      </fieldset>)}
      <button type="button" disabled={items.length >= 20} onClick={() => { generation.current++; setLink(""); setItems([...items, empty()]); }}>Add item</button>
      <p>Each line is rounded to the nearest stroop; half a stroop rounds up.</p>
      <button type="submit">Create invoice link</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {link && <div><label>Invoice link <textarea readOnly value={link} rows={4} /></label><a href={link}>Open invoice</a></div>}
  </main>;
}
