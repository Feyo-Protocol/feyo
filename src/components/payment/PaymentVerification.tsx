"use client";
import { useLocale } from "@/components/LocaleProvider";

import { StatusLink } from "../reliability/StatusLink";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import { useCallback, useEffect, useRef, useState } from "react";
import { crossCheckPayment, type RpcComparison } from "../../lib/stellar/rpc-cross-check";
import { VerifiedPaymentReceipt } from "./VerifiedPaymentReceipt";
import {
  explorerUrl,
  paymentStatusFromVerifiedEvidence,
} from "./status-model";
import {
  DEFAULT_VERIFICATION_TIMEOUT_MS,
  LatestPaymentVerificationRequest,
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
  type TestnetPaymentVerificationFormInput,
  type TestnetPaymentVerificationResult,
  type VerificationInputField,
  type VerificationInputIssue,
} from "../../lib/stellar/payment-verification";
import type { PaymentMemo } from "../../lib/payments/memo";

const emptyForm: TestnetPaymentVerificationFormInput = {
  transactionHash: "",
  source: "",
  destination: "",
  amount: "",
  assetType: "native",
  assetCode: "",
  issuer: "",
};

const resultCopy = {
  not_found: { label: "Not found", tone: "neutral" },
  failed: { label: "Failed transaction", tone: "danger" },
  mismatched: { label: "Payment mismatch", tone: "warning" },
  invalid_request: { label: "Invalid request", tone: "danger" },
  malformed: { label: "Malformed evidence", tone: "danger" },
  unavailable: { label: "Horizon unavailable", tone: "warning" },
} as const;

function shortValue(value: string): string {
  return `${value.slice(0, 8)}…${value.slice(-8)}`;
}

function issueFor(issues: VerificationInputIssue[], field: VerificationInputField) {
  return issues.find((issue) => issue.field === field)?.message;
}

/** Prefill is an untrusted expectation, never a verification result. */
export function PaymentVerification({ initialForm }: { initialForm?: TestnetPaymentVerificationFormInput } = {}) {
  const { t } = useLocale();
  const [rpc, setRpc] = useState<RpcComparison | "checking" | null>(null);
  const [unresolvedConflict, setUnresolvedConflict] = useState<Extract<RpcComparison, { status: "conflict" }> | null>(null);
  const { hideBalances } = usePrivacySettings();
  const [form, setForm] = useState(initialForm ?? emptyForm);
  const [memoMode, setMemoMode] = useState<"any" | "none" | "text" | "id">(initialForm?.memo === undefined ? "any" : initialForm.memo === null ? "none" : initialForm.memo.type);
  const [memoValue, setMemoValue] = useState(initialForm?.memo && initialForm.memo !== null ? initialForm.memo.value : "");
  const [issues, setIssues] = useState<VerificationInputIssue[]>([]);
  const [result, setResult] = useState<TestnetPaymentVerificationResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const requestGuard = useRef(new LatestPaymentVerificationRequest());
  const activeController = useRef<AbortController | null>(null);
  const resultHeading = useRef<HTMLHeadingElement | null>(null);

  const invalidate = useCallback(() => {
    activeController.current?.abort(new DOMException("Verification request cancelled.", "AbortError"));
    activeController.current = null;
    requestGuard.current.invalidate();
    setChecking(false);
    setRpc(null);
    setUnresolvedConflict(null);
  }, []);

  useEffect(() => () => {
    activeController.current?.abort(new DOMException("Verification context changed.", "AbortError"));
    requestGuard.current.invalidate();
  }, []);

  const updateField = useCallback(<K extends keyof TestnetPaymentVerificationFormInput,>(
    field: K,
    value: TestnetPaymentVerificationFormInput[K]
  ) => {
    invalidate();
    setIssues([]);
    setResult(null);
    setCancelled(false);
    setForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "assetType" && value === "native"
        ? { assetCode: "", issuer: "" }
        : {}),
    }));
  }, [invalidate]);

  function updateMemo(mode: "any" | "none" | "text" | "id", value = memoValue) {
    invalidate();
    setIssues([]);
    setResult(null);
    setCancelled(false);
    setMemoMode(mode);
    setMemoValue(value);
    const memo: PaymentMemo | null | undefined = mode === "any" ? undefined : mode === "none" ? null : mode === "text" ? { type: "text", value } : { type: "id", value };
    setForm((current) => ({ ...current, memo }));
  }

  const cancel = useCallback(() => {
    if (!activeController.current) return;
    invalidate();
    setCancelled(true);
    setResult({
      status: "unavailable",
      network: "testnet",
      stage: "transaction",
      message: "Verification was cancelled. No settlement state was changed.",
    });
  }, [invalidate]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    invalidate();
    setCancelled(false);
    const prepared = prepareTestnetPaymentVerification(form);
    if (!prepared.ok) {
      setIssues(prepared.issues);
      setResult({
        status: "invalid_request",
        network: "testnet",
        issues: prepared.issues.map((issue) => issue.message),
        message: "Check the expected payment details. No Horizon request was made.",
      });
      return;
    }

    setIssues([]);
    setResult(null);
    setChecking(true);
    const expected = prepared.expected;
    const token = requestGuard.current.begin(expected);
    const controller = new AbortController();
    activeController.current = controller;
    const next = await verifyTestnetPaymentWithTimeout(expected, {
      signal: controller.signal,
      timeoutMs: DEFAULT_VERIFICATION_TIMEOUT_MS,
    });
    if (!requestGuard.current.isCurrent(token, expected)) return;
    activeController.current = null;
    setChecking(false);
    setResult(next);
  }

  useEffect(() => {
    if (result) resultHeading.current?.focus();
  }, [result]);

  const verifiedPayment = result?.status === "verified"
    ? paymentStatusFromVerifiedEvidence(result.evidence)
    : undefined;
  const verified = result?.status === "verified" && verifiedPayment?.state === "verified";
  const transactionUrl = result?.status === "verified"
    ? explorerUrl(result.evidence.transactionHash, "testnet")
    : result?.status === "failed" || result?.status === "mismatched"
      ? explorerUrl(result.transactionHash, "testnet")
      : undefined;

  async function checkRpc() {
    if (result?.status !== "verified" || activeController.current) return;
    const controller = new AbortController();
    activeController.current = controller;
    setRpc("checking");
    const comparison = await crossCheckPayment(result.evidence, controller.signal);
    if (activeController.current !== controller || controller.signal.aborted) return;
    activeController.current = null;
    setRpc(comparison);
    if (comparison.status === "conflict") setUnresolvedConflict(comparison);
    else if (comparison.status === "confirmed") setUnresolvedConflict(null);
  }

  const conflict = unresolvedConflict;
  const outcome = conflict
    ? { label: "Conflict between Horizon and Stellar RPC", tone: "danger" as const }
    : cancelled
    ? { label: "Verification cancelled", tone: "neutral" as const }
    : result?.status === "unavailable" && result.details?.startsWith("Request timed out after")
      ? { label: "Verification timed out", tone: "warning" as const }
      : verified
        ? { label: "Verified", tone: "success" as const }
        : result && result.status !== "verified"
          ? resultCopy[result.status]
          : null;

  return (
    <section className="workspace-card verification-panel" id="verify" aria-labelledby="verification-title">
      <div className="card-heading">
        <div>
          <p className="card-kicker">05 / NETWORK EVIDENCE</p>
          <h2 id="verification-title">{t("verify")}</h2>
        </div>
        <span className="verification-tag">{t("readOnly")}</span>
      </div>
      <p className="form-intro">
        Compare one public transaction with the payment you expected. This never creates, signs,
        or broadcasts a transaction.
      </p>

      <form className="verification-form" onSubmit={submit} noValidate aria-busy={checking}>
        <div className="verification-field verification-field-wide">
          <label htmlFor="verification-hash">{t("hash")}</label>
          <input
            id="verification-hash"
            name="transactionHash"
            autoComplete="off"
            spellCheck={false}
            placeholder="64 hexadecimal characters"
            value={form.transactionHash}
            aria-invalid={!!issueFor(issues, "transactionHash")}
            aria-describedby="verification-hash-help"
            onChange={(event) => updateField("transactionHash", event.target.value)}
          />
          <span className={issueFor(issues, "transactionHash") ? "field-error" : "field-help"} id="verification-hash-help">
            {issueFor(issues, "transactionHash") ?? "Public Stellar Testnet transaction hash"}
          </span>
        </div>

        <div className="verification-field">
          <label htmlFor="verification-source">{t("source")}</label>
          <input id="verification-source" name="source" autoComplete="off" spellCheck={false} placeholder="G…" value={form.source} aria-invalid={!!issueFor(issues, "source")} aria-describedby="verification-source-help" onChange={(event) => updateField("source", event.target.value)} />
          <span className={issueFor(issues, "source") ? "field-error" : "field-help"} id="verification-source-help">{issueFor(issues, "source") ?? "Account that sent the payment operation"}</span>
        </div>
        <div className="verification-field">
          <label htmlFor="verification-destination">{t("destination")}</label>
          <input id="verification-destination" name="destination" autoComplete="off" spellCheck={false} placeholder="G…" value={form.destination} aria-invalid={!!issueFor(issues, "destination")} aria-describedby="verification-destination-help" onChange={(event) => updateField("destination", event.target.value)} />
          <span className={issueFor(issues, "destination") ? "field-error" : "field-help"} id="verification-destination-help">{issueFor(issues, "destination") ?? "Account that received the payment operation"}</span>
        </div>

        <div className="verification-field">
          <label htmlFor="verification-asset-type">{t("assetType")}</label>
          <select id="verification-asset-type" name="assetType" value={form.assetType} onChange={(event) => updateField("assetType", event.target.value as "native" | "issued")}>
            <option value="native">XLM · Native</option>
            <option value="issued">Issued asset</option>
          </select>
        </div>
        <div className="verification-field">
          <label htmlFor="verification-amount">{t("amount")}</label>
          <input id="verification-amount" name="amount" type={hideBalances ? "password" : "text"} inputMode="decimal" placeholder="0.0000000" value={form.amount} aria-invalid={!!issueFor(issues, "amount")} aria-describedby="verification-amount-help" onChange={(event) => updateField("amount", event.target.value)} />
          <span className={issueFor(issues, "amount") ? "field-error" : "field-help"} id="verification-amount-help">{issueFor(issues, "amount") ?? "Exact decimal value, up to 7 places"}</span>
        </div>
        <div className="verification-field">
          <label htmlFor="verification-memo-mode">Memo expectation</label>
          <select id="verification-memo-mode" value={memoMode} onChange={(event) => updateMemo(event.target.value as "any" | "none" | "text" | "id")}><option value="any">Any memo</option><option value="none">No memo</option><option value="text">Text memo</option><option value="id">ID memo</option></select>
        </div>
        {(memoMode === "text" || memoMode === "id") && <div className="verification-field">
          <label htmlFor="verification-memo">{memoMode === "text" ? "Expected memo text" : "Expected memo ID"}</label>
          <input id="verification-memo" value={memoValue} autoComplete="off" spellCheck={false} aria-invalid={!!issueFor(issues, "memo")} aria-describedby="verification-memo-help" onChange={(event) => updateMemo(memoMode, event.target.value)} />
          <span className={issueFor(issues, "memo") ? "field-error" : "field-help"} id="verification-memo-help">{issueFor(issues, "memo") ?? (memoMode === "text" ? "Exact text, up to 28 UTF-8 bytes" : "Exact unsigned 64-bit integer")}</span>
        </div>}

        {form.assetType === "issued" && (
          <>
            <div className="verification-field">
              <label htmlFor="verification-asset-code">{t("assetCode")}</label>
              <input id="verification-asset-code" name="assetCode" autoComplete="off" spellCheck={false} placeholder="USDC" value={form.assetCode} aria-invalid={!!issueFor(issues, "assetCode")} aria-describedby="verification-asset-code-help" onChange={(event) => updateField("assetCode", event.target.value)} />
              <span className={issueFor(issues, "assetCode") ? "field-error" : "field-help"} id="verification-asset-code-help">{issueFor(issues, "assetCode") ?? "Exact on-chain asset code"}</span>
            </div>
            <div className="verification-field">
              <label htmlFor="verification-issuer">{t("issuer")}</label>
              <input id="verification-issuer" name="issuer" autoComplete="off" spellCheck={false} placeholder="G…" value={form.issuer} aria-invalid={!!issueFor(issues, "issuer")} aria-describedby="verification-issuer-help" onChange={(event) => updateField("issuer", event.target.value)} />
              <span className={issueFor(issues, "issuer") ? "field-error" : "field-help"} id="verification-issuer-help">{issueFor(issues, "issuer") ?? "Required for every issued asset"}</span>
            </div>
          </>
        )}

        <div className="verification-boundary verification-field-wide">
          <span aria-hidden="true">◎</span>
          <div><strong>Official Stellar Testnet Horizon</strong><small>10-second request limit · edits and context changes cancel stale lookups</small></div>
          <span>LOCKED</span>
        </div>
        <div className="verification-actions verification-field-wide">
          <button className="create-draft-button" type="submit" disabled={checking}>
            {checking ? "Checking Horizon…" : "Verify expected payment"}<span>→</span>
          </button>
          {checking && <button className="verification-cancel" type="button" onClick={cancel}>Cancel lookup</button>}
        </div>
      </form>

      <div className="verification-live" aria-live="polite" aria-atomic="true">
        {checking && <p className="verification-checking" role="status"><span className="loading-dot" /> Reading transaction and operation evidence…</p>}
        {result && outcome && (
          <article className={`verification-result ${outcome.tone}`} aria-labelledby="verification-result-title">
            <p className="verification-result-kicker">VERIFICATION OUTCOME</p>
            <h3 id="verification-result-title" ref={resultHeading} tabIndex={-1}>{outcome.label}</h3>
            <p>{result.status === "verified" ? "Horizon confirms a successful transaction with one payment operation matching every expected field." : result.message}</p>
            {verified && (
              <div>
                <button type="button" className="refresh-button" disabled={rpc === "checking"} onClick={checkRpc}>
                  {rpc === "checking" ? "Checking Stellar RPC…" : "Cross-check with Stellar RPC"}
                </button>
                {conflict && (rpc === "checking" || !rpc || rpc.status !== "conflict") && (
                  <p role="alert">Unresolved conflict in {conflict.fields.join(", ")}. A new lookup has not established agreement between the sources.</p>
                )}
                {rpc && rpc !== "checking" && (
                  <p role={rpc.status === "conflict" ? "alert" : "status"}>
                    <strong>Stellar RPC · </strong>
                    {rpc.status === "conflict" ? "Conflict in " + rpc.fields.join(", ") + ". Check the evidence before relying on this payment."
                      : rpc.status === "not_available" ? "Not available in this source." + (rpc.outsideHistory ? " This ledger predates retained history." : "")
                      : rpc.status === "confirmed" ? "Confirmed. Both sources agree."
                      : rpc.status === "malformed" ? "Malformed response. No comparison possible."
                      : rpc.status === "cancelled" ? "Check cancelled." : "Unavailable. Try again later."}
                  </p>
                )}
              </div>
            )}
            {result.status === "invalid_request" && <ul>{result.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
            {result.status === "mismatched" && <p><strong>Fields that did not match:</strong> {result.mismatches.join(", ").replace("operation_type", "operation type")}</p>}
            {result.status === "malformed" && <p><strong>Rejected {result.stage} evidence:</strong> {result.details}</p>}
            {result.status === "unavailable" && result.details && <p><strong>Details:</strong> {result.details}</p>}
            {(result.status === "unavailable" || result.status === "malformed") && <StatusLink />}

            {result.status === "verified" && verified && (
              <dl className="verification-evidence">
                <div><dt>Transaction</dt><dd><code title={result.evidence.transactionHash}>{shortValue(result.evidence.transactionHash)}</code></dd></div>
                <div><dt>Ledger</dt><dd>{result.evidence.ledger}</dd></div>
                <div><dt>Operation</dt><dd>{result.evidence.operationId}</dd></div>
                <div><dt>Closed at</dt><dd>{new Date(result.evidence.ledgerClosedAt).toLocaleString()}</dd></div>
                <div><dt>Source</dt><dd><code title={result.evidence.source}>{shortValue(result.evidence.source)}</code></dd></div>
                <div><dt>Destination</dt><dd><code title={result.evidence.destination}>{shortValue(result.evidence.destination)}</code></dd></div>
                <div><dt>Amount</dt><dd><SensitiveAmount value={form.amount} unit={result.evidence.asset.code} /><br /><small><SensitiveAmount value={result.evidence.amountStroops} unit="stroops" /></small></dd></div>
                {result.evidence.asset.type === "issued" && <div><dt>Issuer</dt><dd><code title={result.evidence.asset.issuer}>{shortValue(result.evidence.asset.issuer)}</code></dd></div>}
                <div><dt>Memo</dt><dd>{result.evidence.memo === null ? "None" : result.evidence.memo.type === "text" ? `Text: ${result.evidence.memo.value}` : `ID: ${result.evidence.memo.value}`}</dd></div>
              </dl>
            )}
            {(result.status === "failed" || result.status === "mismatched") && (
              <dl className="verification-evidence">
                <div><dt>Transaction</dt><dd><code title={result.transactionHash}>{shortValue(result.transactionHash)}</code></dd></div>
                <div><dt>Ledger</dt><dd>{result.ledger}</dd></div>
              </dl>
            )}
            {transactionUrl && <p className="verification-explorer"><a href={transactionUrl} target="_blank" rel="noopener noreferrer">View this transaction on Stellar Expert Testnet (opens in a new tab)</a></p>}
            <p className="verification-disclaimer">Testnet evidence only. Test assets have no monetary value.</p>
          </article>
        )}
      </div>
      {result?.status === "verified" && verified && <VerifiedPaymentReceipt key={`${result.evidence.transactionHash}:${result.evidence.verifiedAt}`} evidence={result.evidence} />}
    </section>
  );
}
