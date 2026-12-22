"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { donationFragment, donationPaymentPath, donationProgress, parseDonationFragment, type Donation } from "@/lib/payments/donation";

export default function Donations() {
  const [recipient, setRecipient] = useState("");
  const [title, setTitle] = useState("");
  const [code, setCode] = useState("");
  const [issuer, setIssuer] = useState("");
  const [start, setStart] = useState("");
  const [goal, setGoal] = useState("");
  const [suggestions, setSuggestions] = useState("");
  const [amount, setAmount] = useState("");
  const [link, setLink] = useState("");
  const [donation, setDonation] = useState<Donation | null>(null);
  const [progress, setProgress] = useState<{ amount: string; incomplete: boolean } | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const update = () => {
      setDonation(null); setProgress(null); setMessage("");
      if (location.hash) try { setDonation(parseDonationFragment(location.hash)); }
      catch (e) { setMessage((e as Error).message); }
      setLoading(false);
    };
    update(); addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  useEffect(() => {
    if (!donation?.goal) return;
    const controller = new AbortController();
    donationProgress(donation, controller.signal).then(setProgress).catch(() => {
      if (!controller.signal.aborted) setMessage("Could not load Testnet payments. Try again later.");
    });
    return () => controller.abort();
  }, [donation]);
  function create(e: React.FormEvent) {
    e.preventDefault(); setMessage(""); setLink("");
    try {
      const d: Donation = { v: 1, recipient, title, asset: code ? { code, issuer } : "XLM", start,
        goal: goal || null, suggestions: suggestions ? suggestions.split(",").map(s => s.trim()) : [] };
      setLink(location.origin + "/app/donate" + donationFragment(d));
    } catch (e) { setMessage((e as Error).message); }
  }
  if (loading) return <main className="workspace-shell"><p>Loading…</p></main>;
  if (donation) return <main className="workspace-shell">
    <Link href="/app">Workspace</Link><h1>{donation.title}</h1>
    <p>Testnet only. Feyo has not verified this organizer. Confirm the full recipient independently.</p>
    <p>Recipient: {donation.recipient}</p>
    <p>Asset: {donation.asset === "XLM" ? "XLM" : donation.asset.code + " · issuer " + donation.asset.issuer}</p>
    {donation.goal && <section><h2>Goal: {donation.goal}</h2>
      <p>Payments since {donation.start}: {progress ? progress.amount + (progress.incomplete ? " (incomplete)" : "") : "Not loaded"}</p>
      <p>This total may include payments from the organizer and is not proof of support. It covers at most the latest 200 operations.</p></section>}
    <p>Choose an amount or enter your own.</p>
    {donation.suggestions.map((s, i) => <button key={i} type="button" onClick={() => setAmount(s)}>{s}</button>)}
    <label>Amount <input value={amount} inputMode="decimal" onChange={e => setAmount(e.target.value)} /></label>
    <button type="button" onClick={() => { try { location.assign(donationPaymentPath(donation, amount)); } catch (e) { setMessage((e as Error).message); } }}>Review payment</button>
    {message && <p role="alert">{message}</p>}
  </main>;
  if (message && typeof window !== "undefined" && location.hash) return <main className="workspace-shell"><p role="alert">{message}</p><Link href="/app/donate">Create a donation page</Link></main>;
  return <main className="workspace-shell"><Link href="/app">Workspace</Link><h1>Create a Testnet donation page</h1>
    <p>Anyone can put a name in a link. Your public address and the details are visible to anyone who has it.</p>
    <form className="draft-form" onSubmit={create}>
      <label>Title <input value={title} maxLength={100} onChange={e => { setTitle(e.target.value); setLink(""); }} required /></label>
      <label>Recipient G-address <input value={recipient} onChange={e => { setRecipient(e.target.value); setLink(""); }} required /></label>
      <label>Issued asset code (leave empty for XLM) <input value={code} onChange={e => { setCode(e.target.value); setLink(""); }} /></label>
      {code && <label>Issuer G-address <input value={issuer} onChange={e => { setIssuer(e.target.value); setLink(""); }} /></label>}
      <label>Start date (UTC) <input type="date" value={start} onChange={e => { setStart(e.target.value); setLink(""); }} required /></label>
      <label>Optional goal <input value={goal} onChange={e => { setGoal(e.target.value); setLink(""); }} /></label>
      <label>Up to four suggested amounts, comma separated <input value={suggestions} onChange={e => { setSuggestions(e.target.value); setLink(""); }} /></label>
      <button type="submit">Create donation link</button>
    </form>
    {message && <p role="alert">{message}</p>}
    {link && <div><label>Donation link <textarea readOnly value={link} rows={4} /></label><a href={link}>Open donation page</a></div>}
  </main>;
}
