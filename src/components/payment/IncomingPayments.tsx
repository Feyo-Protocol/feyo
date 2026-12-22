"use client";

import { StatusLink } from "../reliability/StatusLink";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import { useCallback, useEffect, useRef, useState } from "react";
import { PaymentWatch } from "./PaymentWatch";
import { parsePaymentAmount } from "@/lib/payments/money";
import { isValidStellarPublicKey } from "@/lib/stellar/address";
import {
  appendPage,
  fetchIncomingPayments,
  matchesAmountAndAsset,
  type IncomingPayment,
  type IncomingPaymentList,
  type IncomingPaymentsError,
  type PaymentFilter,
} from "@/lib/stellar/incoming-payments";

interface IncomingPaymentsProps {
  /** Connected Testnet account. Mount with a key that changes with account and network. */
  account: string;
  onVerify: (payment: IncomingPayment) => void;
}

type LoadState = { status: "idle" | "loading" | "loading_more" | "cancelled" } | { status: "error"; error: IncomingPaymentsError };

const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-5)}`;

const errorTitle: Record<IncomingPaymentsError["code"], string> = {
  invalid_address: "Cannot read payments",
  unfunded_account: "Account not funded",
  rate_limited: "Rate limited",
  unavailable: "Horizon unavailable",
  malformed_response: "Unexpected response",
};

/** Read-only list of received classic payments. A row is never a receipt. */
export function IncomingPayments({ account, onVerify }: IncomingPaymentsProps) {
  const [list, setList] = useState<IncomingPaymentList | null>(null);
  const [load, setLoad] = useState<LoadState>({ status: "idle" });
  const [filterAsset, setFilterAsset] = useState<"none" | "native" | "issued">("none");
  const [filterCode, setFilterCode] = useState("");
  const [filterIssuer, setFilterIssuer] = useState("");
  const { hideBalances } = usePrivacySettings();
  const [filterAmount, setFilterAmount] = useState("");
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const onPayments = useCallback((payments: IncomingPayment[]) => {
    setList(previous => {
      const byId = new Map((previous?.payments ?? []).map(p => [p.operationId, p]));
      for (const payment of payments) byId.set(payment.operationId, payment);
      return { payments: [...byId.values()].sort((a, b) => BigInt(a.operationId) > BigInt(b.operationId) ? -1 : 1), nextCursor: previous?.nextCursor ?? null, leftOut: previous?.leftOut ?? { outgoing: 0, path_payment: 0, create_account: 0, failed: 0, other: 0, malformed: 0 } };
    });
  }, []);

  async function read(cursor?: string) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoad({ status: cursor ? "loading_more" : "loading" });
    const result = await fetchIncomingPayments(account, { cursor, signal: current.signal });
    // A newer request, refresh or unmount supersedes this answer.
    if (controller.current !== current || current.signal.aborted) return;
    controller.current = null;
    if (!result.ok) { setLoad({ status: "error", error: result.error }); return; }
    setList((previous) => appendPage(cursor ? previous : null, result.value));
    setLoad({ status: "idle" });
  }

  function cancelLookup() {
    controller.current?.abort();
    controller.current = null;
    setLoad({ status: "cancelled" });
  }

  let filter: PaymentFilter | null = null;
  let filterProblem = "";
  if (filterAsset !== "none") {
    const amount = parsePaymentAmount(filterAmount.trim());
    if (!amount.ok) filterProblem = "Enter the exact amount to compare.";
    else if (filterAsset === "native") filter = { asset: { type: "native", code: "XLM" }, amount: amount.value.value };
    else if (!/^[A-Za-z0-9]{1,12}$/.test(filterCode.trim()) || !isValidStellarPublicKey(filterIssuer.trim())) filterProblem = "Enter the exact asset code and full issuer address.";
    else filter = { asset: { type: "issued", code: filterCode.trim(), issuer: filterIssuer.trim() }, amount: amount.value.value };
  }
  const shown = list ? (filter ? list.payments.filter((p) => matchesAmountAndAsset(p, filter)) : list.payments) : [];
  const leftOut = list ? Object.values(list.leftOut).reduce((a, b) => a + b, 0) : 0;
  const busy = load.status === "loading" || load.status === "loading_more";

  return (
    <section className="workspace-card incoming-payments" id="incoming" aria-labelledby="incoming-title">
      <div className="card-heading">
        <div><p className="card-kicker">RECEIVED · READ ONLY</p><h2 id="incoming-title">Incoming Testnet payments</h2></div>
        <button type="button" className="refresh-button" disabled={busy} onClick={() => void read()}>{list ? "↻ Refresh" : "Load recent payments"}</button>
        {busy && <button type="button" className="refresh-button" onClick={cancelLookup}>Cancel payment lookup</button>}
      </div>
      <p className="form-intro">Classic payments received by <code title={account}>{short(account)}</code>, newest first, from Testnet Horizon. A row here is not a receipt; open it in Verify to check the exact transaction.</p>

      <PaymentWatch account={account} onPayments={onPayments} />
      <fieldset className="incoming-filter">
        <legend>Compare with a request</legend>
        <label htmlFor="incoming-filter-asset">Asset</label>
        <select id="incoming-filter-asset" value={filterAsset} onChange={(e) => setFilterAsset(e.target.value as typeof filterAsset)}>
          <option value="none">Show all payments</option>
          <option value="native">XLM · Native</option>
          <option value="issued">Issued asset</option>
        </select>
        {filterAsset === "issued" && <>
          <label htmlFor="incoming-filter-code">Exact asset code</label><input id="incoming-filter-code" autoComplete="off" spellCheck={false} value={filterCode} onChange={(e) => setFilterCode(e.target.value)} />
          <label htmlFor="incoming-filter-issuer">Full asset issuer</label><input id="incoming-filter-issuer" autoComplete="off" spellCheck={false} placeholder="G…" value={filterIssuer} onChange={(e) => setFilterIssuer(e.target.value)} />
        </>}
        {filterAsset !== "none" && <><label htmlFor="incoming-filter-amount">Exact amount</label><input id="incoming-filter-amount" type={hideBalances ? "password" : "text"} inputMode="decimal" value={filterAmount} onChange={(e) => setFilterAmount(e.target.value)} /></>}
        {filterProblem && <p className="field-help">{filterProblem}</p>}
      </fieldset>

      <div role="status" aria-live="polite" className="incoming-status">
        {load.status === "loading" && <p>Reading received payments from Testnet Horizon…</p>}
        {load.status === "cancelled" && <p>Payment lookup cancelled. You can load or refresh again.</p>}
        {load.status === "error" && <p><strong>{errorTitle[load.error.code]}.</strong> {load.error.message}</p>}
        {list && load.status !== "loading" && (filter
          ? <p>{shown.length === 0 ? "No loaded payment matches this amount and asset." : `${shown.length} loaded payment${shown.length === 1 ? "" : "s"} match${shown.length === 1 ? "es" : ""} this amount and asset.`} Requests carry no unique reference, so a match does not show that a particular request was paid.{shown.length > 1 ? " More than one payment matches; all are shown." : ""}</p>
          : <p>{list.payments.length === 0 ? "No incoming classic payments in the loaded records." : `${list.payments.length} incoming payment${list.payments.length === 1 ? "" : "s"} loaded.`}</p>)}
        {list && leftOut > 0 && <p>{leftOut} other record{leftOut === 1 ? " was" : "s were"} left out: {[
          [list.leftOut.outgoing, "outgoing"], [list.leftOut.path_payment, "path payment"], [list.leftOut.create_account, "account creation"],
          [list.leftOut.failed, "failed"], [list.leftOut.other, "other operation"], [list.leftOut.malformed, "could not be read"],
        ].filter(([n]) => (n as number) > 0).map(([n, label]) => `${n} ${label}`).join(", ")}.</p>}
      </div>

      {load.status === "error" && (load.error.code === "unavailable" || load.error.code === "rate_limited" || load.error.code === "malformed_response") && <StatusLink />}

      {shown.length > 0 && <ol className="incoming-list">
        {shown.map((p) => (
          <li key={p.operationId} data-testid="incoming-payment">
            <div><strong><SensitiveAmount value={p.amount} unit={p.asset.code} /></strong>{p.asset.type === "issued" && <small> · issuer <code>{p.asset.issuer}</code></small>}</div>
            <dl>
              <dt>From</dt><dd><code>{p.from}</code></dd>
              <dt>Time</dt><dd><time dateTime={p.createdAt}>{p.createdAt}</time></dd>
              <dt>Transaction</dt><dd><code title={p.transactionHash}>{short(p.transactionHash)}</code> · operation {p.operationId}</dd>
            </dl>
            {filter && <p className="incoming-match">Matches this amount and asset</p>}
            <button type="button" className="refresh-button" onClick={() => onVerify(p)}>Open in Verify</button>
          </li>
        ))}
      </ol>}

      {list?.nextCursor && <button type="button" className="refresh-button" disabled={busy} onClick={() => void read(list.nextCursor ?? undefined)}>{load.status === "loading_more" ? "Loading…" : "Load more"}</button>}
    </section>
  );
}
