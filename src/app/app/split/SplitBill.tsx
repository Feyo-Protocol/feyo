"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { parsePaymentAmount } from "@/lib/payments/money";
import { isIssuedRequestAsset } from "@/lib/payments/request";
import {
  addBillSplit,
  confirmShareMatch,
  createBillSplit,
  deleteBillSplit,
  evaluateSplitProgress,
  formatStroops,
  MAX_SPLIT_PEOPLE,
  readBillSplits,
  rejectShareMatch,
  unconfirmShareMatch,
  updateBillSplit,
  writeBillSplits,
  type BillSplit,
  type SplitMode,
} from "@/lib/payments/split-bill";
import { parseStellarDestination } from "@/lib/stellar/address";
import { appendPage, fetchIncomingPayments, type IncomingPaymentList } from "@/lib/stellar/incoming-payments";

interface LookupState {
  readonly loading: boolean;
  readonly list: IncomingPaymentList | null;
  readonly error: string;
  readonly retryable: boolean;
}

const emptySubscribe = () => () => {};

function assetCodeOf(asset: BillSplit["asset"]): string {
  return isIssuedRequestAsset(asset) ? asset.code : "XLM";
}

function previewEqualRemainder(totalAmount: string, count: number): string {
  const parsed = parsePaymentAmount(totalAmount.trim());
  if (!parsed.ok || count < 2 || count > MAX_SPLIT_PEOPLE) return "";
  const countBig = BigInt(count);
  if (parsed.value.minorUnits < countBig) {
    return `Total is too small for ${count} shares (minimum ${formatStroops(countBig)}).`;
  }
  const base = parsed.value.minorUnits / countBig;
  const remainder = parsed.value.minorUnits % countBig;
  if (remainder === BigInt(0)) {
    return `Each of the ${count} shares is exactly ${formatStroops(base)}.`;
  }
  const remainderCount = Number(remainder);
  return `Base share is ${formatStroops(base)}. Remainder of ${remainder.toString()} stroop${remainder === BigInt(1) ? "" : "s"} (${formatStroops(remainder)}) goes 1 stroop each to the first ${remainderCount} ${remainderCount === 1 ? "person" : "people"}.`;
}

export default function SplitBill() {
  const { hideBalances } = usePrivacySettings();
  const [title, setTitle] = useState("");
  const [destination, setDestination] = useState("");
  const [assetType, setAssetType] = useState<"native" | "issued">("native");
  const [assetCode, setAssetCode] = useState("");
  const [assetIssuer, setAssetIssuer] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [mode, setMode] = useState<SplitMode>("equal");
  const [peopleCount, setPeopleCount] = useState(2);
  const [equalNames, setEqualNames] = useState<string[]>(["", ""]);
  const [customRows, setCustomRows] = useState<Array<{ name: string; amount: string }>>([
    { name: "", amount: "" },
    { name: "", amount: "" },
  ]);
  const [formError, setFormError] = useState("");
  const [formStatus, setFormStatus] = useState("");

  const [splits, setSplits] = useState<BillSplit[]>([]);
  const [damagedSavedData, setDamagedSavedData] = useState(false);
  const [storageWarning, setStorageWarning] = useState("");
  const [lookups, setLookups] = useState<Record<string, LookupState>>({});
  const [qrOpenKey, setQrOpenKey] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<Record<string, string>>({});
  const copyTokens = useRef<Record<string, number>>({});
  const controllers = useRef<Record<string, AbortController>>({});
  const origin = useSyncExternalStore(emptySubscribe, () => window.location.origin, () => "");

  useEffect(() => {
    const loaded = readBillSplits(typeof window !== "undefined" ? window.localStorage : undefined);
    queueMicrotask(() => {
      setSplits(loaded.splits);
      setDamagedSavedData(loaded.damaged);
    });
  }, []);

  useEffect(() => {
    const active = controllers.current;
    return () => {
      for (const controller of Object.values(active)) controller.abort();
    };
  }, []);

  function updatePeopleCount(nextRaw: number) {
    const clamped = Number.isFinite(nextRaw) ? Math.min(Math.max(Math.trunc(nextRaw), 2), MAX_SPLIT_PEOPLE) : 2;
    setPeopleCount(clamped);
    setEqualNames((prev) => Array.from({ length: clamped }, (_, index) => prev[index] ?? ""));
  }

  function addCustomRow() {
    if (customRows.length >= MAX_SPLIT_PEOPLE) return;
    setCustomRows((prev) => [...prev, { name: "", amount: "" }]);
  }

  function removeCustomRow(index: number) {
    if (customRows.length <= 2) return;
    setCustomRows((prev) => prev.filter((_, i) => i !== index));
  }

  const equalPreview = useMemo(
    () => (mode === "equal" ? previewEqualRemainder(totalAmount, peopleCount) : ""),
    [mode, totalAmount, peopleCount],
  );

  function persist(next: BillSplit[], messageOnFail: string): boolean {
    setSplits(next);
    const saved = writeBillSplits(window.localStorage, next);
    setStorageWarning(saved ? "" : messageOnFail);
    if (saved) setDamagedSavedData(false);
    return saved;
  }

  function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    setFormStatus("");
    const asset = assetType === "native" ? ("XLM" as const) : { code: assetCode.trim(), issuer: assetIssuer.trim() };
    const result = mode === "equal"
      ? createBillSplit({
        mode: "equal",
        title: title.trim(),
        destination: destination.trim(),
        asset,
        totalAmount: totalAmount.trim(),
        names: equalNames,
      })
      : createBillSplit({
        mode: "custom",
        title: title.trim(),
        destination: destination.trim(),
        asset,
        totalAmount: totalAmount.trim(),
        shares: customRows.map((row) => ({ name: row.name, amount: row.amount.trim() })),
      });
    if (!result.ok) {
      setFormError(result.message);
      return;
    }
    const next = addBillSplit(splits, result.split);
    persist(next, "Split created in this tab, but browser storage could not save it.");
    setFormStatus(`Created "${result.split.title}" with ${result.split.shares.length} request links.`);
  }

  function handleDeleteSplit(id: string) {
    controllers.current[id]?.abort();
    delete controllers.current[id];
    const next = deleteBillSplit(splits, id);
    persist(next, "Deleted split in this tab, but browser storage could not be updated.");
  }

  function handleConfirm(split: BillSplit, shareId: string, payment: NonNullable<ReturnType<typeof evaluateSplitProgress>["shares"][number]["possibleMatch"]>) {
    const updated = confirmShareMatch(split, shareId, payment);
    persist(updateBillSplit(splits, updated), "Confirmed in this tab, but browser storage could not be updated.");
  }

  function handleReject(split: BillSplit, shareId: string, operationId: string) {
    const updated = rejectShareMatch(split, shareId, operationId);
    persist(updateBillSplit(splits, updated), "Rejected in this tab, but browser storage could not be updated.");
  }

  function handleUnconfirm(split: BillSplit, shareId: string) {
    const updated = unconfirmShareMatch(split, shareId);
    persist(updateBillSplit(splits, updated), "Updated in this tab, but browser storage could not be updated.");
  }

  function handleClearRejections(split: BillSplit, shareId: string) {
    const updated: BillSplit = {
      ...split,
      shares: split.shares.map((s) => (s.id === shareId ? { ...s, rejectedOperationIds: [] } : s)),
    };
    persist(updateBillSplit(splits, updated), "Updated in this tab, but browser storage could not be updated.");
  }

  async function checkPayments(split: BillSplit, cursor?: string) {
    const parsedDestination = parseStellarDestination(split.destination);
    if (!parsedDestination) return;
    controllers.current[split.id]?.abort();
    const controller = new AbortController();
    controllers.current[split.id] = controller;
    setLookups((prev) => ({
      ...prev,
      [split.id]: {
        loading: true,
        list: cursor ? (prev[split.id]?.list ?? null) : null,
        error: "",
        retryable: false,
      },
    }));
    const result = await fetchIncomingPayments(parsedDestination.baseAddress, {
      cursor,
      limit: 200,
      signal: controller.signal,
    });
    if (controllers.current[split.id] !== controller || controller.signal.aborted) return;
    delete controllers.current[split.id];
    if (!result.ok) {
      setLookups((prev) => ({
        ...prev,
        [split.id]: {
          loading: false,
          list: prev[split.id]?.list ?? null,
          error: result.error.message,
          retryable: result.error.code === "unavailable" || result.error.code === "rate_limited" || result.error.code === "malformed_response",
        },
      }));
      return;
    }
    setLookups((prev) => ({
      ...prev,
      [split.id]: {
        loading: false,
        list: appendPage(cursor ? (prev[split.id]?.list ?? null) : null, result.value),
        error: "",
        retryable: false,
      },
    }));
  }

  function cancelLookup(splitId: string) {
    controllers.current[splitId]?.abort();
    delete controllers.current[splitId];
    setLookups((prev) => ({
      ...prev,
      [splitId]: {
        loading: false,
        list: prev[splitId]?.list ?? null,
        error: "Payment lookup cancelled. You can check again.",
        retryable: false,
      },
    }));
  }

  async function copyLink(shareId: string, url: string) {
    const token = (copyTokens.current[shareId] ?? 0) + 1;
    copyTokens.current[shareId] = token;
    try {
      await navigator.clipboard.writeText(url);
      if (copyTokens.current[shareId] === token) {
        setCopyFeedback((prev) => ({ ...prev, [shareId]: "Link copied." }));
      }
    } catch {
      if (copyTokens.current[shareId] === token) {
        setCopyFeedback((prev) => ({ ...prev, [shareId]: "Could not copy. Open the link or scan the QR code instead." }));
      }
    }
  }

  return (
    <main className="workspace-shell">
      <header className="workspace-nav">
        <Link className="workspace-brand" href="/">feyo</Link>
        <nav aria-label="Split bill navigation">
          <Link href="/app">Payment workspace</Link>
          <Link href="/app/requests">Request payment</Link>
        </nav>
        <span className="network-pill">Stellar Testnet</span>
      </header>

      <section className="workspace-heading">
        <div>
          <p className="workspace-eyebrow">Split a Testnet bill</p>
          <h1>Divide a total into request links.</h1>
          <p>Split an XLM or issued-asset total equally or with custom shares in exact stroops, create one request link per person, and check incoming payments against each share.</p>
        </div>
      </section>

      <PanelBoundary title="Create bill split">
        <section className="workspace-card request-panel" aria-labelledby="split-create-title">
          <h2 id="split-create-title">New bill split</h2>
          <p>Names stay in this browser and never go into a link. Test assets have no monetary value.</p>
          <form className="draft-form" noValidate onSubmit={handleCreate}>
            <label htmlFor="split-title">Bill name (optional, local only)</label>
            <input id="split-title" maxLength={48} placeholder="e.g. Dinner" value={title} onChange={(e) => setTitle(e.target.value)} />

            <label htmlFor="split-destination">Recipient public address</label>
            <input id="split-destination" autoComplete="off" spellCheck={false} placeholder="G…" value={destination} onChange={(e) => setDestination(e.target.value)} />

            <fieldset className="request-asset-choice">
              <legend>Requested asset</legend>
              <label>
                <input type="radio" name="split-asset" value="native" checked={assetType === "native"} onChange={() => setAssetType("native")} /> XLM (native)
              </label>
              <label>
                <input type="radio" name="split-asset" value="issued" checked={assetType === "issued"} onChange={() => setAssetType("issued")} /> Issued asset
              </label>
            </fieldset>

            {assetType === "issued" && (
              <>
                <label htmlFor="split-asset-code">Exact asset code</label>
                <input id="split-asset-code" autoComplete="off" spellCheck={false} maxLength={12} placeholder="USDC" value={assetCode} onChange={(e) => setAssetCode(e.target.value)} />
                <label htmlFor="split-asset-issuer">Full asset issuer address</label>
                <input id="split-asset-issuer" autoComplete="off" spellCheck={false} placeholder="G…" value={assetIssuer} onChange={(e) => setAssetIssuer(e.target.value)} />
              </>
            )}

            <label htmlFor="split-total">Total amount in {assetType === "native" ? "XLM" : "the issued asset"}</label>
            <input id="split-total" type={hideBalances ? "password" : "text"} inputMode="decimal" placeholder="0.00" value={totalAmount} onChange={(e) => setTotalAmount(e.target.value)} />

            <fieldset className="request-asset-choice">
              <legend>How to split</legend>
              <label>
                <input type="radio" name="split-mode" value="equal" checked={mode === "equal"} onChange={() => setMode("equal")} /> Equal shares
              </label>
              <label>
                <input type="radio" name="split-mode" value="custom" checked={mode === "custom"} onChange={() => setMode("custom")} /> Custom amounts
              </label>
            </fieldset>

            {mode === "equal" ? (
              <>
                <label htmlFor="split-people-count">Number of people (2 to {MAX_SPLIT_PEOPLE})</label>
                <input
                  id="split-people-count"
                  type="number"
                  min={2}
                  max={MAX_SPLIT_PEOPLE}
                  value={peopleCount}
                  onChange={(e) => updatePeopleCount(Number(e.target.value))}
                />
                {equalPreview && <p className="field-help" data-testid="equal-split-preview">{equalPreview}</p>}
                <div className="split-share-inputs">
                  {equalNames.map((name, index) => (
                    <div key={index} className="split-share-row">
                      <label htmlFor={`split-person-name-${index}`}>Person {index + 1} name (optional, local only)</label>
                      <input
                        id={`split-person-name-${index}`}
                        maxLength={48}
                        placeholder={`Person ${index + 1}`}
                        value={name}
                        onChange={(e) => setEqualNames((prev) => prev.map((v, i) => (i === index ? e.target.value : v)))}
                      />
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="split-share-inputs">
                {customRows.map((row, index) => (
                  <div key={index} className="split-custom-row">
                    <div>
                      <label htmlFor={`split-custom-name-${index}`}>Person {index + 1} name</label>
                      <input
                        id={`split-custom-name-${index}`}
                        maxLength={48}
                        placeholder={`Person ${index + 1}`}
                        value={row.name}
                        onChange={(e) => setCustomRows((prev) => prev.map((item, i) => (i === index ? { ...item, name: e.target.value } : item)))}
                      />
                    </div>
                    <div>
                      <label htmlFor={`split-custom-amount-${index}`}>Person {index + 1} amount</label>
                      <input
                        id={`split-custom-amount-${index}`}
                        type={hideBalances ? "password" : "text"}
                        inputMode="decimal"
                        placeholder="0.00"
                        value={row.amount}
                        onChange={(e) => setCustomRows((prev) => prev.map((item, i) => (i === index ? { ...item, amount: e.target.value } : item)))}
                      />
                    </div>
                    {customRows.length > 2 && (
                      <button type="button" className="refresh-button" onClick={() => removeCustomRow(index)}>Remove</button>
                    )}
                  </div>
                ))}
                {customRows.length < MAX_SPLIT_PEOPLE && (
                  <button type="button" className="refresh-button" onClick={addCustomRow}>Add person</button>
                )}
              </div>
            )}

            {formError && <p className="field-error" role="alert">{formError}</p>}
            {formStatus && <p role="status">{formStatus}</p>}
            <button className="create-draft-button" type="submit">Create split links</button>
          </form>
        </section>
      </PanelBoundary>

      <PanelBoundary title="Saved bill splits">
        <section className="workspace-card request-panel" aria-labelledby="saved-splits-title">
          <h2 id="saved-splits-title">Saved splits</h2>
          <p>Saved only in this browser. A matching incoming payment is a possible match until you confirm it, and one payment never counts for two shares.</p>
          {damagedSavedData && <p className="reliability-warning" role="alert">Some saved split data was damaged and could not be read. You can still create new splits.</p>}
          {storageWarning && <p className="field-error" role="alert">{storageWarning}</p>}

          {splits.length === 0 ? (
            <p className="field-help">No bill splits saved in this browser yet.</p>
          ) : (
            <div className="split-list">
              {splits.map((split) => {
                const lookup = lookups[split.id];
                const progress = evaluateSplitProgress(split, lookup?.list?.payments ?? []);
                const code = assetCodeOf(split.asset);
                const remainderShares = split.shares.filter((s) => s.remainderStroops !== "0");
                return (
                  <article key={split.id} className="split-card" data-testid="bill-split-card">
                    <div className="sent-request-head">
                      <h3>{split.title} · <SensitiveAmount value={split.totalAmount} unit={code} /></h3>
                      <button
                        type="button"
                        className="refresh-button"
                        aria-label={`Delete split ${split.title}`}
                        onClick={() => handleDeleteSplit(split.id)}
                      >
                        Delete split
                      </button>
                    </div>
                    <dl className="sent-request-details">
                      <div><dt>Recipient</dt><dd><code>{split.destination}</code></dd></div>
                      {isIssuedRequestAsset(split.asset) && (
                        <div><dt>Asset issuer</dt><dd><code>{split.asset.issuer}</code></dd></div>
                      )}
                      <div><dt>Confirmed</dt><dd data-testid="split-confirmed-total"><SensitiveAmount value={progress.confirmedFormatted} unit={code} /></dd></div>
                      <div><dt>Left to confirm</dt><dd data-testid="split-remaining-total"><SensitiveAmount value={progress.remainingToConfirmFormatted} unit={code} /></dd></div>
                      {progress.possibleMatchStroops > BigInt(0) && (
                        <div><dt>Unconfirmed possible matches</dt><dd><SensitiveAmount value={progress.possibleMatchFormatted} unit={code} /></dd></div>
                      )}
                    </dl>
                    {split.remainderStroops !== "0" && (
                      <p className="field-help" data-testid="split-remainder-note">
                        Remainder of {split.remainderStroops} stroop{split.remainderStroops === "1" ? "" : "s"} ({formatStroops(BigInt(split.remainderStroops))} {code}) added 1 stroop each to: {remainderShares.map((s) => s.name).join(", ")}.
                      </p>
                    )}

                    <div className="sent-request-actions">
                      <button type="button" className="refresh-button" disabled={lookup?.loading} onClick={() => void checkPayments(split)}>
                        {lookup?.loading ? "Checking…" : lookup?.list ? "Refresh payments" : "Check incoming payments"}
                      </button>
                      {lookup?.loading && (
                        <button type="button" className="refresh-button" onClick={() => cancelLookup(split.id)}>Cancel lookup</button>
                      )}
                      {lookup?.list?.nextCursor && !lookup.loading && (
                        <button type="button" className="refresh-button" onClick={() => void checkPayments(split, lookup.list?.nextCursor ?? undefined)}>Load older payments</button>
                      )}
                    </div>

                    {lookup?.error && (
                      <div role="alert">
                        <p className="field-error">{lookup.error}</p>
                        {lookup.retryable && <StatusLink />}
                      </div>
                    )}

                    <ol className="split-shares-list">
                      {progress.shares.map((view) => {
                        const shareUrl = origin ? `${origin}/app/requests${view.requestFragment}` : `/app/requests${view.requestFragment}`;
                        const qrKey = `${split.id}:${view.share.id}`;
                        const qrOpen = qrOpenKey === qrKey;
                        return (
                          <li key={view.share.id} className="split-share-item" data-testid="split-share-item" data-status={view.status}>
                            <div className="sent-request-head">
                              <strong><bdi>{view.share.name}</bdi> · <SensitiveAmount value={view.share.amount} unit={code} /></strong>
                              <span className={`sent-request-badge ${view.status === "confirmed" ? "open" : view.status === "possible_match" ? "expired" : "closed"}`}>
                                {view.status === "confirmed" ? "Confirmed" : view.status === "possible_match" ? "Possible match" : "Waiting"}
                              </span>
                            </div>
                            {view.share.remainderStroops !== "0" && (
                              <p className="field-help">Includes +{view.share.remainderStroops} stroop rounding remainder.</p>
                            )}
                            <div className="sent-request-actions">
                              <a className="refresh-button sent-request-link" href={shareUrl}>Open request</a>
                              <button type="button" className="refresh-button" onClick={() => void copyLink(view.share.id, shareUrl)}>Copy link</button>
                              <button type="button" className="refresh-button" aria-expanded={qrOpen} onClick={() => setQrOpenKey(qrOpen ? null : qrKey)}>
                                {qrOpen ? "Hide QR" : "Show QR"}
                              </button>
                            </div>
                            {copyFeedback[view.share.id] && <p className="field-help" aria-live="polite">{copyFeedback[view.share.id]}</p>}
                            {qrOpen && (hideBalances ? <p>QR code hidden by your privacy setting.</p> : <PaymentQr value={shareUrl} label={`QR code for ${view.share.name} (${view.share.amount} ${code})`} />)}

                            {view.status === "confirmed" && view.share.confirmedPayment && (
                              <div className="split-match-box confirmed">
                                <p>Confirmed payment: <strong><SensitiveAmount value={view.share.confirmedPayment.amount} unit={code} /></strong> from <code>{view.share.confirmedPayment.from}</code></p>
                                <p>Time <time dateTime={view.share.confirmedPayment.createdAt}>{view.share.confirmedPayment.createdAt}</time> · Tx <code>{view.share.confirmedPayment.transactionHash}</code></p>
                                <button type="button" className="refresh-button" onClick={() => handleUnconfirm(split, view.share.id)}>Undo confirm</button>
                              </div>
                            )}

                            {view.status === "possible_match" && view.possibleMatch && (
                              <div className="split-match-box possible">
                                <p>Possible match found — confirm only after checking the sender and ledger hash.</p>
                                <p><strong><SensitiveAmount value={view.possibleMatch.amount} unit={code} /></strong> from <code>{view.possibleMatch.from}</code></p>
                                <p>Time <time dateTime={view.possibleMatch.createdAt}>{view.possibleMatch.createdAt}</time> · Tx <code>{view.possibleMatch.transactionHash}</code></p>
                                <div className="sent-request-actions">
                                  <button type="button" className="refresh-button" onClick={() => handleConfirm(split, view.share.id, view.possibleMatch!)}>Confirm match</button>
                                  <button type="button" className="refresh-button" onClick={() => handleReject(split, view.share.id, view.possibleMatch!.operationId)}>Reject match</button>
                                </div>
                              </div>
                            )}

                            {view.status === "unpaid" && view.share.rejectedOperationIds.length > 0 && (
                              <div className="sent-request-actions">
                                <span className="field-help">{view.share.rejectedOperationIds.length} rejected match{view.share.rejectedOperationIds.length === 1 ? "" : "es"}.</span>
                                <button type="button" className="refresh-button" onClick={() => handleClearRejections(split, view.share.id)}>Reset rejected</button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </PanelBoundary>
    </main>
  );
}
