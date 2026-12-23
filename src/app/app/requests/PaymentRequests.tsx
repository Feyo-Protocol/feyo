"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  createTestnetPaymentRequest,
  formatRequestTimeLeft,
  isIssuedRequestAsset,
  parsePaymentRequestFragment,
  paymentRequestFragment,
} from "@/lib/payments/request";
import {
  addSentRequest,
  closeSentRequest,
  createSentRequestRecord,
  findPossibleRequestMatches,
  readSentRequests,
  removeSentRequest,
  sentRequestStatus,
  writeSentRequests,
  type SentRequestPaymentMatch,
  type SentRequestRecord,
} from "@/lib/payments/sent-requests";
import { createSep7Link, parseSep7Link } from "@/lib/payments/sep7";
import { shareOrCopy } from "@/lib/payments/share";
import { parseStellarDestination } from "@/lib/stellar/address";
import { appendPage, fetchIncomingPayments, type IncomingPaymentList } from "@/lib/stellar/incoming-payments";
import Workspace from "../Workspace";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { PaymentQrScanner } from "@/components/payment/PaymentQrScanner";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";

type ExpiryPreset = "none" | "15m" | "1h" | "24h" | "7d" | "custom";

const PRESET_MS: Record<Exclude<ExpiryPreset, "none" | "custom">, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "24h": 24 * 60 * 60_000,
  "7d": 7 * 24 * 60 * 60_000,
};

interface MatchLookupState {
  readonly loading: boolean;
  readonly list: IncomingPaymentList | null;
  readonly matches: SentRequestPaymentMatch[];
  readonly error: string;
}

const emptySubscribe = () => () => {};

function assetDisplay(request: SentRequestRecord["request"]): string {
  return isIssuedRequestAsset(request.asset) ? request.asset.code : "XLM";
}

function statusLabel(status: "open" | "expired" | "closed"): string {
  if (status === "open") return "Open";
  if (status === "expired") return "Expired";
  return "Closed";
}

export default function PaymentRequests({ asset }: { asset?: { code: string; issuer: string } }) {
  const { hideBalances } = usePrivacySettings();
  const [fragment, setFragment] = useState<string | null>(null);
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [assetType, setAssetType] = useState<"native" | "issued">(asset ? "issued" : "native");
  const [assetCode, setAssetCode] = useState(asset?.code ?? "");
  const [assetIssuer, setAssetIssuer] = useState(asset?.issuer ?? "");
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("none");
  const [customExpiry, setCustomExpiry] = useState("");
  const [sep7Link, setSep7Link] = useState("");
  const [incomingLink, setIncomingLink] = useState("");
  const [incoming, setIncoming] = useState<Extract<ReturnType<typeof parseSep7Link>, { ok: true }> | null>(null);
  const [importError, setImportError] = useState("");
  const [link, setLink] = useState("");
  const [linkHasExpiry, setLinkHasExpiry] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [sentRequests, setSentRequests] = useState<SentRequestRecord[]>([]);
  const [damagedSavedData, setDamagedSavedData] = useState(false);
  const [storageWarning, setStorageWarning] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [qrOpenId, setQrOpenId] = useState<string | null>(null);
  const [itemFeedback, setItemFeedback] = useState<Record<string, string>>({});
  const [matchStates, setMatchStates] = useState<Record<string, MatchLookupState>>({});
  const generation = useRef({ value: 0 });
  const itemCopyTokens = useRef<Record<string, number>>({});
  const lookupControllers = useRef<Record<string, AbortController>>({});
  const origin = useSyncExternalStore(emptySubscribe, () => window.location.origin, () => "");

  useEffect(() => {
    const token = generation.current;
    const update = () => {
      token.value++;
      setFragment(window.location.hash);
      setIncoming(null);
      setLink("");
      setLinkHasExpiry(false);
      setSep7Link("");
      setFeedback("");
    };
    update();
    window.addEventListener("hashchange", update);
    return () => { token.value++; window.removeEventListener("hashchange", update); };
  }, []);

  useEffect(() => {
    const loaded = readSentRequests(typeof window !== "undefined" ? window.localStorage : undefined);
    queueMicrotask(() => {
      setSentRequests(loaded.requests);
      setDamagedSavedData(loaded.damaged);
    });
  }, []);

  useEffect(() => {
    const controllers = lookupControllers.current;
    return () => {
      for (const controller of Object.values(controllers)) controller.abort();
    };
  }, []);

  useEffect(() => {
    if (fragment) return;
    let minSlice: number | null = null;
    const currentNow = Date.now();
    for (const item of sentRequests) {
      if (item.closedAt !== undefined || item.request.expiresAt === undefined) continue;
      const info = formatRequestTimeLeft(item.request.expiresAt, currentNow);
      if (!info.expired && info.nextTickMs !== null) {
        minSlice = minSlice === null ? info.nextTickMs : Math.min(minSlice, info.nextTickMs);
      }
    }
    const sync = () => setNowMs(Date.now());
    const timer = minSlice !== null ? setTimeout(sync, minSlice) : undefined;
    const onVisible = () => { if (!document.hidden) sync(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", sync);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", sync);
    };
  }, [fragment, sentRequests, nowMs]);

  function edit() {
    generation.current.value++;
    setLink("");
    setLinkHasExpiry(false);
    setSep7Link("");
    setFeedback("");
  }

  function resolveExpiryIso(currentNowMs: number): { ok: true; expiresAt?: string } | { ok: false; message: string } {
    if (expiryPreset === "none") return { ok: true };
    if (expiryPreset === "custom") {
      if (!customExpiry.trim()) return { ok: false, message: "Enter an expiry date and time, or choose No expiry." };
      const parsedMs = Date.parse(customExpiry);
      if (!Number.isFinite(parsedMs) || parsedMs <= currentNowMs) {
        return { ok: false, message: "Choose a future expiry date and time." };
      }
      return { ok: true, expiresAt: new Date(parsedMs).toISOString() };
    }
    return { ok: true, expiresAt: new Date(currentNowMs + PRESET_MS[expiryPreset]).toISOString() };
  }

  function generate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const currentNowMs = Date.now();
    const expiry = resolveExpiryIso(currentNowMs);
    if (!expiry.ok) {
      setLink("");
      setLinkHasExpiry(false);
      setSep7Link("");
      setFeedback(expiry.message);
      return;
    }
    const result = createTestnetPaymentRequest(
      destination,
      amount,
      assetType === "native" ? "XLM" : { code: assetCode.trim(), issuer: assetIssuer.trim() },
      expiry.expiresAt !== undefined ? { expiresAt: expiry.expiresAt } : undefined,
    );
    if (!result.ok) {
      setLink("");
      setLinkHasExpiry(false);
      setSep7Link("");
      setFeedback(result.message);
      return;
    }
    generation.current.value++;
    const createdUrl = `${window.location.origin}/app/requests${paymentRequestFragment(result.request)}`;
    setLink(createdUrl);
    setLinkHasExpiry(result.request.expiresAt !== undefined);
    setSep7Link(result.request.asset === "XLM" && result.request.expiresAt === undefined ? createSep7Link(result.request) : "");
    setFeedback("Request link created. No payment has been made.");

    const record = createSentRequestRecord(result.request, currentNowMs);
    const nextList = addSentRequest(sentRequests, record);
    setSentRequests(nextList);
    setNowMs(currentNowMs);
    const saved = writeSentRequests(window.localStorage, nextList);
    setStorageWarning(saved ? "" : "Created link, but browser storage could not save it locally.");
    if (saved) setDamagedSavedData(false);
  }

  async function copy(value: string) {
    const current = generation.current.value;
    try {
      await navigator.clipboard.writeText(value);
      if (generation.current.value === current) setFeedback("Request link copied.");
    } catch {
      if (generation.current.value === current) setFeedback("Could not copy. Select and copy the link below.");
    }
  }

  async function shareRequest(value: string) {
    const current = generation.current.value;
    const result = await shareOrCopy({
      title: "Feyo Testnet payment request",
      url: value,
      copyValue: value,
      copyLabel: "Request link",
    });
    if (generation.current.value === current) setFeedback(result.message);
  }

  async function copySentLink(id: string, value: string) {
    const token = (itemCopyTokens.current[id] ?? 0) + 1;
    itemCopyTokens.current[id] = token;
    try {
      await navigator.clipboard.writeText(value);
      if (itemCopyTokens.current[id] === token) {
        setItemFeedback((prev) => ({ ...prev, [id]: "Request link copied." }));
      }
    } catch {
      if (itemCopyTokens.current[id] === token) {
        setItemFeedback((prev) => ({ ...prev, [id]: "Could not copy. Open the link or scan the QR code instead." }));
      }
    }
  }

  async function shareSentLink(id: string, value: string) {
    const token = (itemCopyTokens.current[id] ?? 0) + 1;
    itemCopyTokens.current[id] = token;
    const result = await shareOrCopy({
      title: "Feyo Testnet payment request",
      url: value,
      copyValue: value,
      copyLabel: "Request link",
    });
    if (itemCopyTokens.current[id] === token) {
      setItemFeedback((prev) => ({ ...prev, [id]: result.message }));
    }
  }

  function handleCloseSentRequest(id: string) {
    const currentNowMs = Date.now();
    const next = closeSentRequest(sentRequests, id, currentNowMs);
    setSentRequests(next);
    setNowMs(currentNowMs);
    const saved = writeSentRequests(window.localStorage, next);
    if (!saved) setStorageWarning("Updated list in this tab, but browser storage could not be updated.");
  }

  function handleRemoveSentRequest(id: string) {
    lookupControllers.current[id]?.abort();
    delete lookupControllers.current[id];
    const next = removeSentRequest(sentRequests, id);
    setSentRequests(next);
    if (qrOpenId === id) setQrOpenId(null);
    const saved = writeSentRequests(window.localStorage, next);
    if (!saved) setStorageWarning("Removed from this tab, but browser storage could not be updated.");
  }

  async function checkMatches(record: SentRequestRecord, cursor?: string) {
    const parsedDestination = parseStellarDestination(record.request.destination);
    if (!parsedDestination) return;
    lookupControllers.current[record.id]?.abort();
    const controller = new AbortController();
    lookupControllers.current[record.id] = controller;
    setMatchStates((prev) => ({
      ...prev,
      [record.id]: {
        loading: true,
        list: cursor ? (prev[record.id]?.list ?? null) : null,
        matches: cursor ? (prev[record.id]?.matches ?? []) : [],
        error: "",
      },
    }));
    const result = await fetchIncomingPayments(parsedDestination.baseAddress, {
      cursor,
      limit: 200,
      signal: controller.signal,
    });
    if (lookupControllers.current[record.id] !== controller || controller.signal.aborted) return;
    delete lookupControllers.current[record.id];
    if (!result.ok) {
      setMatchStates((prev) => ({
        ...prev,
        [record.id]: {
          loading: false,
          list: prev[record.id]?.list ?? null,
          matches: prev[record.id]?.matches ?? [],
          error: result.error.message,
        },
      }));
      return;
    }
    setMatchStates((prev) => {
      const nextList = appendPage(cursor ? (prev[record.id]?.list ?? null) : null, result.value);
      return {
        ...prev,
        [record.id]: {
          loading: false,
          list: nextList,
          matches: findPossibleRequestMatches(record, nextList.payments),
          error: "",
        },
      };
    });
  }

  function cancelMatchLookup(id: string) {
    lookupControllers.current[id]?.abort();
    delete lookupControllers.current[id];
    setMatchStates((prev) => ({
      ...prev,
      [id]: {
        loading: false,
        list: prev[id]?.list ?? null,
        matches: prev[id]?.matches ?? [],
        error: "Payment lookup cancelled. You can check again.",
      },
    }));
  }

  if (fragment === null) return <main className="workspace-shell"><p role="status">Loading payment request…</p></main>;
  if (incoming) return <>
    {incoming.senderMessage && <p className="workspace-shell">Sender message: {incoming.senderMessage}</p>}
    <Workspace key={incomingLink} paymentRequest={incoming.request} />
  </>;
  if (fragment) {
    const agentProposed = new URLSearchParams(window.location.search).get("source") === "agent";
    const parsed = parsePaymentRequestFragment(fragment);
    if (parsed.ok) return <Workspace key={fragment} paymentRequest={parsed.request} agentProposed={agentProposed} />;
    return <main className="workspace-shell"><section className="workspace-card request-panel"><h1>Cannot open payment request</h1><p role="alert">{parsed.message}</p><Link href="/app/requests">Create a new request</Link><p><Link href="/app">Open workspace</Link></p></section></main>;
  }

  return <main className="workspace-shell">
    <header className="workspace-nav workspace-nav-wrap"><Link className="workspace-brand" href="/">feyo</Link><Link href="/app">Payment workspace</Link><Link href="/app/pay-me">Pay me profile</Link><Link href="/app/split">Split a bill</Link><span className="network-pill">Stellar Testnet</span></header>
    <section className="workspace-heading"><div><p className="workspace-eyebrow">Request a Testnet payment</p><h1>Share the payment details.</h1><p>Create an XLM or issued-asset request for a customer or another tester. They review the recipient and amount, then approve any payment in their own wallet.</p></div></section>
    <section className="workspace-card request-panel" aria-labelledby="request-title">
      <h2 id="request-title">Create a payment request</h2>
      <p>Test assets have no monetary value. The recipient address, asset and amount will be visible to anyone with this link.</p>
      <form className="draft-form" noValidate onSubmit={generate}>
        <label htmlFor="request-recipient">Recipient public address</label><input id="request-recipient" autoComplete="off" spellCheck={false} placeholder="G…" value={destination} onChange={(event) => { edit(); setDestination(event.target.value); }} />
        <fieldset className="request-asset-choice"><legend>Requested asset</legend>
          <label><input type="radio" name="request-asset" value="native" checked={assetType === "native"} onChange={() => { edit(); setAssetType("native"); }} /> XLM (native)</label>
          <label><input type="radio" name="request-asset" value="issued" checked={assetType === "issued"} onChange={() => { edit(); setAssetType("issued"); }} /> Issued asset</label>
        </fieldset>
        {assetType === "issued" && <>
          <label htmlFor="request-asset-code">Exact asset code</label><input id="request-asset-code" autoComplete="off" spellCheck={false} placeholder="USDC" maxLength={12} value={assetCode} onChange={(event) => { edit(); setAssetCode(event.target.value); }} />
          <label htmlFor="request-asset-issuer">Full asset issuer address</label><input id="request-asset-issuer" autoComplete="off" spellCheck={false} placeholder="G…" value={assetIssuer} onChange={(event) => { edit(); setAssetIssuer(event.target.value); }} />
          <p className="field-help">Codes are case-sensitive. The same code from another issuer is a different asset. Feyo does not check who the issuer is.</p>
        </>}
        <label htmlFor="request-amount">Exact amount in {assetType === "native" ? "XLM" : "the issued asset"}</label><input id="request-amount" type={hideBalances ? "password" : "text"} inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => { edit(); setAmount(event.target.value); }} />
        <label htmlFor="request-expiry">Expiry (optional)</label>
        <select id="request-expiry" value={expiryPreset} onChange={(event) => { edit(); setExpiryPreset(event.target.value as ExpiryPreset); }}>
          <option value="none">No expiry</option>
          <option value="15m">15 minutes</option>
          <option value="1h">1 hour</option>
          <option value="24h">24 hours</option>
          <option value="7d">7 days</option>
          <option value="custom">Custom date and time</option>
        </select>
        {expiryPreset === "custom" && <>
          <label htmlFor="request-expiry-custom">Expiry date and time</label>
          <input id="request-expiry-custom" type="datetime-local" value={customExpiry} onChange={(event) => { edit(); setCustomExpiry(event.target.value); }} />
        </>}
        <p className="field-help">Anyone can edit a link, so expiry is a reminder for honest payers, not protection.</p>
        <p className="field-help">Stellar Testnet · {assetType === "native" ? "Native XLM" : "Exact code and issuer"} · Up to 7 decimal places</p>
        <button className="create-draft-button" type="submit">Create request link</button>
      </form>
      <p role="status">{feedback}</p>
      {link && <div className="draft-form">{hideBalances ? <p>Request link and QR are hidden by your privacy setting. Turn off hiding to view or copy this request.</p> : <><label htmlFor="generated-request">Shareable request link</label><textarea id="generated-request" readOnly value={link} rows={4} /><div className="sent-request-actions"><button type="button" className="refresh-button" onClick={() => void shareRequest(link)}>Share</button><button type="button" className="refresh-button" onClick={() => void copy(link)}>Copy request link</button></div><a href={link}>Open request for review</a>{linkHasExpiry && assetType === "native" && <p className="field-help">SEP-7 links do not carry an expiry date, so only the Feyo request link is shown.</p>}<PaymentQr value={link} label="QR code for this Testnet payment request" /></>}</div>}
      {sep7Link && <div className="draft-form">{hideBalances ? <p>SEP-7 payment link hidden by your privacy setting.</p> : <>
        <label htmlFor="generated-sep7">SEP-7 payment link</label>
        <textarea id="generated-sep7" readOnly value={sep7Link} rows={3} />
        <button type="button" className="refresh-button" onClick={() => void copy(sep7Link)}>Copy SEP-7 link</button>
      </>}</div>}
      <form className="draft-form" onSubmit={(event) => {
        event.preventDefault();
        const result = parseSep7Link(incomingLink.trim());
        if (result.ok) { setImportError(""); setIncoming(result); }
        else setImportError(result.message);
      }}>
        <label htmlFor="incoming-sep7">Paste a Testnet SEP-7 payment link</label>
        <input id="incoming-sep7" value={incomingLink} onChange={(event) => { setIncomingLink(event.target.value); setImportError(""); }} />
        {importError && <p role="alert">{importError}</p>}
        <button type="submit" className="refresh-button">Review SEP-7 request</button>
      </form>
      <PaymentQrScanner />
      <p>Requests are reusable and can be paid more than once. Feyo does not track invoices or authenticate the merchant. Confirm the recipient through a trusted channel. Opening a request never signs or sends funds.</p>
      <Link href="/docs/payment-requests">How payment requests work</Link>
    </section>

    <section className="workspace-card request-panel" aria-labelledby="sent-requests-title">
      <h2 id="sent-requests-title">Sent requests</h2>
      <p>Saved only in this browser. Closing a request here does not cancel a link someone already has, and the Stellar network does not enforce expiry — late payments can still arrive.</p>
      {damagedSavedData && <p className="reliability-warning" role="alert">Some saved sent requests data was damaged and could not be read. You can still create new requests.</p>}
      {storageWarning && <p className="field-error" role="alert">{storageWarning}</p>}
      {sentRequests.length === 0 ? (
        <p className="field-help">No sent requests saved in this browser yet.</p>
      ) : (
        <ol className="sent-requests-list">
          {sentRequests.map((item) => {
            const status = sentRequestStatus(item, nowMs);
            const itemFragment = paymentRequestFragment(item.request);
            const itemUrl = origin ? `${origin}/app/requests${itemFragment}` : `/app/requests${itemFragment}`;
            const assetText = assetDisplay(item.request);
            const timeLeft = item.request.expiresAt ? formatRequestTimeLeft(item.request.expiresAt, nowMs) : null;
            const matchState = matchStates[item.id];
            const qrOpen = qrOpenId === item.id;
            return (
              <li key={item.id} className="sent-request-item" data-testid="sent-request-item" data-status={status}>
                <div className="sent-request-head">
                  <h3><SensitiveAmount value={item.request.amount} unit={assetText} /></h3>
                  <span className={`sent-request-badge ${status}`}>{statusLabel(status)}</span>
                </div>
                <dl className="sent-request-details">
                  <div><dt>Recipient</dt><dd><code>{item.request.destination}</code></dd></div>
                  {isIssuedRequestAsset(item.request.asset) && (
                    <div><dt>Issuer</dt><dd><code>{item.request.asset.issuer}</code></dd></div>
                  )}
                  <div><dt>Created (UTC)</dt><dd><time dateTime={item.createdAt}>{item.createdAt}</time></dd></div>
                  {item.request.expiresAt && (
                    <div>
                      <dt>Expires (UTC)</dt>
                      <dd>
                        <time dateTime={item.request.expiresAt}>{item.request.expiresAt}</time>
                        {status === "open" && timeLeft && !timeLeft.expired && <span> · {timeLeft.label}</span>}
                      </dd>
                    </div>
                  )}
                  {item.closedAt && (
                    <div><dt>Closed (UTC)</dt><dd><time dateTime={item.closedAt}>{item.closedAt}</time></dd></div>
                  )}
                </dl>
                <div className="sent-request-actions">
                  <a className="refresh-button sent-request-link" href={itemUrl}>Open review</a>
                  <button type="button" className="refresh-button" onClick={() => void shareSentLink(item.id, itemUrl)}>Share</button>
                  <button type="button" className="refresh-button" onClick={() => void copySentLink(item.id, itemUrl)}>Copy link</button>
                  <button type="button" className="refresh-button" aria-expanded={qrOpen} onClick={() => setQrOpenId(qrOpen ? null : item.id)}>
                    {qrOpen ? "Hide QR code" : "Show QR code"}
                  </button>
                  <button type="button" className="refresh-button" disabled={matchState?.loading} onClick={() => void checkMatches(item)}>
                    {matchState?.loading ? "Checking…" : "Check matching payments"}
                  </button>
                  {matchState?.loading && (
                    <button type="button" className="refresh-button" onClick={() => cancelMatchLookup(item.id)}>Cancel lookup</button>
                  )}
                  {status !== "closed" && (
                    <button type="button" className="refresh-button" onClick={() => handleCloseSentRequest(item.id)}>Close request</button>
                  )}
                  <button type="button" className="refresh-button" onClick={() => handleRemoveSentRequest(item.id)}>Remove</button>
                </div>
                {itemFeedback[item.id] && <p className="field-help" aria-live="polite">{itemFeedback[item.id]}</p>}
                {qrOpen && (
                  <div className="sent-request-qr">
                    {hideBalances ? <p>QR code hidden by your privacy setting.</p> : <PaymentQr value={itemUrl} label={`QR code for ${item.request.amount} ${assetText} sent request`} />}
                  </div>
                )}
                {matchState && (
                  <div className="sent-request-matches" aria-live="polite">
                    {matchState.error && <p className="field-error" role="alert">{matchState.error}</p>}
                    {!matchState.loading && !matchState.error && matchState.list && (
                      matchState.matches.length === 0 ? (
                        <p className="field-help">No matching incoming payments found in loaded Horizon records.</p>
                      ) : (
                        <>
                          <p className="field-help">
                            {matchState.matches.length} possible matching payment{matchState.matches.length === 1 ? "" : "s"} found. Request links have no unique ID, and late payments can still arrive on Testnet. Verify the transaction hash in the workspace.
                          </p>
                          <ul className="sent-request-match-list">
                            {matchState.matches.map((match) => (
                              <li key={match.payment.operationId}>
                                <strong><SensitiveAmount value={match.payment.amount} unit={match.payment.asset.code} /></strong>
                                {match.lateAfterExpiry && <span className="sent-request-late"> · Arrived after expiry (late match)</span>}
                                {match.beforeLocalCreation && <span className="field-help"> · Before local creation time</span>}
                                <p>From <code>{match.payment.from}</code></p>
                                <p>Time <time dateTime={match.payment.createdAt}>{match.payment.createdAt}</time> · Tx <code>{match.payment.transactionHash}</code></p>
                              </li>
                            ))}
                          </ul>
                        </>
                      )
                    )}
                    {matchState.list?.nextCursor && !matchState.loading && (
                      <button type="button" className="refresh-button" onClick={() => void checkMatches(item, matchState.list?.nextCursor ?? undefined)}>
                        Load older payments
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  </main>;
}
