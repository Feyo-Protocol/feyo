"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PaymentAsset } from "../../lib/payments/intent";
import type { StellarAssetBalance } from "../../lib/stellar/account-balances";
import {
  prepareClaim,
  readClaimAttempt,
  resolveClaimAttempt,
  saveClaimAttempt,
  type ClaimPreview,
} from "../../lib/stellar/claim-attempt";
import {
  buildUnsignedRefundablePaymentPreview,
  canTakeBackRefundablePayment,
  clearResolvedRefundableAttempt,
  confirmRefundablePaymentReview,
  fetchSentRefundablePayments,
  formatDeadlineLocalAndUtc,
  persistSignedRefundableAttempt,
  readRefundablePaymentAttempt,
  reconcileRefundablePaymentAttempt,
  submitPersistedRefundableAttempt,
  type RefundableAttemptOutcome,
  type ReviewedRefundablePayment,
  type SentRefundablePayment,
  type StoredRefundableAttempt,
  type UnsignedRefundablePaymentPreview,
} from "../../lib/stellar/refundable-payment";
import type { WalletAdapter } from "../../wallet/types";
import { SensitiveAmount } from "../privacy/SensitiveAmount";

type DeadlinePreset = "1h" | "24h" | "7d" | "custom";

const PRESET_SECONDS: Record<Exclude<DeadlinePreset, "custom">, number> = {
  "1h": 3600,
  "24h": 86_400,
  "7d": 7 * 86_400,
};

function assetKey(asset: PaymentAsset): string {
  return asset.type === "native" ? "native:XLM" : `issued:${asset.code}:${asset.issuer}`;
}

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function RefundablePayments({
  source,
  walletAdapter,
  balances,
}: {
  source?: string;
  walletAdapter: WalletAdapter;
  balances: StellarAssetBalance[] | null;
}) {
  const [recipient, setRecipient] = useState("");
  const [selectedKey, setSelectedKey] = useState("native:XLM");
  const [amount, setAmount] = useState("");
  const [deadlinePreset, setDeadlinePreset] = useState<DeadlinePreset>("24h");
  const [customDeadline, setCustomDeadline] = useState("");
  const [preview, setPreview] = useState<UnsignedRefundablePaymentPreview | null>(null);
  const [review, setReview] = useState<ReviewedRefundablePayment | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState("");
  const [sendMessage, setSendMessage] = useState("");

  const [attempt, setAttempt] = useState<StoredRefundableAttempt | null>(null);
  const [attemptError, setAttemptError] = useState("");
  const [outcome, setOutcome] = useState<RefundableAttemptOutcome | null>(null);

  const [sentList, setSentList] = useState<SentRefundablePayment[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listMessage, setListMessage] = useState("");
  const [takeBackReason, setTakeBackReason] = useState<Record<string, string>>({});

  // Reuses the exact #91 claim flow for taking back an unclaimed payment after the deadline.
  const [reclaimPreview, setReclaimPreview] = useState<ClaimPreview | null>(null);
  const [reclaimApproved, setReclaimApproved] = useState(false);
  const [reclaimSavedHash, setReclaimSavedHash] = useState("");
  const [reclaimBusy, setReclaimBusy] = useState(false);
  const [reclaimMessage, setReclaimMessage] = useState("");

  const abortRef = useRef<AbortController | null>(null);

  const assets = useMemo(() => {
    const list: PaymentAsset[] = [{ type: "native", code: "XLM" }];
    for (const balance of balances ?? []) {
      if (balance.kind === "issued") {
        list.push({ type: "issued", code: balance.code, issuer: balance.issuer });
      }
    }
    return list;
  }, [balances]);

  const currentAsset =
    assets.find((item) => assetKey(item) === selectedKey) ?? assets[0];

  function refreshSavedAttempts() {
    const storage = browserStorage();
    if (!source || !storage) {
      setAttempt(null);
      setReclaimSavedHash("");
      return;
    }
    const stored = readRefundablePaymentAttempt(storage, source);
    if (stored.status === "stored") {
      setAttempt(stored.attempt);
      setAttemptError("");
    } else if (stored.status === "invalid") {
      setAttempt(null);
      setAttemptError(stored.message);
    } else {
      setAttempt(null);
      setAttemptError("");
    }
    const claim = readClaimAttempt(storage, source);
    setReclaimSavedHash(claim.ok ? (claim.value?.preview.hash ?? "") : "Stored claim invalid");
  }

  useEffect(() => {
    queueMicrotask(() => {
      refreshSavedAttempts();
    });
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  function resolveDeadlineEpoch(): { ok: true; epoch: string } | { ok: false; message: string } {
    const nowSec = Math.floor(Date.now() / 1000);
    if (deadlinePreset !== "custom") {
      return { ok: true, epoch: String(nowSec + PRESET_SECONDS[deadlinePreset]) };
    }
    if (!customDeadline) {
      return { ok: false, message: "Choose a custom claim deadline date and time." };
    }
    const ms = Date.parse(customDeadline);
    if (!Number.isFinite(ms)) {
      return { ok: false, message: "Enter a valid claim deadline date and time." };
    }
    return { ok: true, epoch: String(Math.floor(ms / 1000)) };
  }

  async function handleBuildPreview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!source || sendBusy) return;
    const deadline = resolveDeadlineEpoch();
    if (!deadline.ok) {
      setSendError(deadline.message);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSendBusy(true);
    setSendError("");
    setSendMessage("");
    setPreview(null);
    setReview(null);
    setAcknowledged(false);

    const built = await buildUnsignedRefundablePaymentPreview(
      source,
      {
        recipient,
        asset: currentAsset,
        amount,
        deadlineEpoch: deadline.epoch,
      },
      { signal: controller.signal },
    );
    if (controller.signal.aborted) return;
    setSendBusy(false);
    if (!built.ok) {
      setSendError(built.message);
      return;
    }
    setPreview(built.value);
  }

  function handleConfirmReview() {
    if (!preview) return;
    const confirmed = confirmRefundablePaymentReview(preview, { acknowledged });
    if (!confirmed.ok) {
      setSendError(confirmed.message);
      return;
    }
    setSendError("");
    setReview(confirmed.value);
  }

  async function handleSign() {
    if (!review || !walletAdapter.signReviewedRefundable || sendBusy) return;
    const storage = browserStorage();
    if (!storage) {
      setSendError("Browser storage is unavailable. Nothing was signed or submitted.");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSendBusy(true);
    setSendError("");
    setSendMessage("");

    const signed = await walletAdapter.signReviewedRefundable(review, {
      approved: true,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    if (!signed.ok) {
      setSendBusy(false);
      setSendError(signed.message);
      return;
    }
    const saved = await persistSignedRefundableAttempt(review, signed.value, { storage });
    if (controller.signal.aborted) return;
    setSendBusy(false);
    if (!saved.ok) {
      setSendError(saved.message);
      return;
    }
    setPreview(null);
    setReview(null);
    setAcknowledged(false);
    setAttempt(saved.value);
    setOutcome(null);
    setSendMessage(
      "Signed and saved locally. Not submitted yet. Review the transaction hash before choosing Submit refundable payment.",
    );
  }

  async function handleAttemptAction(submit: boolean) {
    if (!attempt || sendBusy) return;
    const storage = browserStorage();
    if (!storage) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSendBusy(true);
    setSendError("");
    setSendMessage("");

    const result = submit
      ? await submitPersistedRefundableAttempt(attempt, {
          storage,
          confirmWallet: () => walletAdapter.confirmActiveTestnetAccount(attempt.source),
          signal: controller.signal,
        })
      : await reconcileRefundablePaymentAttempt(attempt, { signal: controller.signal });
    if (controller.signal.aborted) return;
    setSendBusy(false);
    setOutcome(result);
    refreshSavedAttempts();
    if (result.status === "confirmed") {
      setSendMessage(result.message);
      void loadSentList();
    } else if (result.status === "blocked" || result.status === "failed") {
      setSendError(result.message);
    } else {
      setSendMessage(result.message);
    }
  }

  async function handleClearAttempt() {
    if (!attempt || !outcome || sendBusy) return;
    const storage = browserStorage();
    if (!storage) return;
    setSendBusy(true);
    const cleared = await clearResolvedRefundableAttempt(
      storage,
      attempt.source,
      attempt.attemptId,
      outcome,
    );
    setSendBusy(false);
    if (!cleared.ok) {
      setSendError(cleared.message);
      return;
    }
    setAttempt(null);
    setOutcome(null);
    setSendMessage("Resolved refundable payment attempt cleared.");
    void loadSentList();
  }

  async function loadSentList() {
    if (!source || listLoading) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setListLoading(true);
    setListMessage("");
    setTakeBackReason({});
    const storage = browserStorage();
    const result = await fetchSentRefundablePayments(source, {
      storage: storage ?? undefined,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    setListLoading(false);
    if (!result.ok) {
      setListMessage(result.message);
      return;
    }
    setSentList(result.value);
    if (result.value.length === 0) {
      setListMessage("No sent refundable payments found for this Testnet account.");
    }
  }

  async function handleTakeBack(payment: SentRefundablePayment) {
    if (!source || reclaimBusy) return;
    const nowSeconds = BigInt(Math.floor(Date.now() / 1000));
    const check = canTakeBackRefundablePayment(payment, nowSeconds);
    if (!check.allowed) {
      setTakeBackReason((prev) => ({ ...prev, [payment.balanceId]: check.reason }));
      return;
    }
    if (!payment.claimableBalance) return;
    setTakeBackReason((prev) => {
      const next = { ...prev };
      delete next[payment.balanceId];
      return next;
    });
    setReclaimBusy(true);
    setReclaimMessage("");
    setReclaimPreview(null);
    setReclaimApproved(false);

    const prepared = await prepareClaim(source, payment.claimableBalance);
    setReclaimBusy(false);
    if (!prepared.ok) {
      setReclaimMessage(prepared.message);
      return;
    }
    setReclaimPreview(prepared.value);
  }

  async function handleSignTakeBack() {
    if (!reclaimPreview || !reclaimApproved || reclaimBusy || !walletAdapter.signReviewedClaim) return;
    const storage = browserStorage();
    if (!storage) {
      setReclaimMessage("Browser storage is unavailable.");
      return;
    }
    setReclaimBusy(true);
    setReclaimMessage("");
    const signed = await walletAdapter.signReviewedClaim(reclaimPreview, reclaimApproved);
    if (!signed.ok) {
      setReclaimBusy(false);
      setReclaimMessage(signed.message);
      return;
    }
    const saved = await saveClaimAttempt(storage, reclaimPreview, signed.value);
    setReclaimBusy(false);
    if (!saved.ok) {
      setReclaimMessage(saved.message);
      return;
    }
    setReclaimPreview(null);
    setReclaimApproved(false);
    refreshSavedAttempts();
    setReclaimMessage(
      "Take-back claim signed and saved. Not submitted yet. Choose Submit take-back to reclaim the balance.",
    );
  }

  async function handleResolveTakeBack(submit: boolean) {
    if (!source || reclaimBusy) return;
    const storage = browserStorage();
    if (!storage) return;
    setReclaimBusy(true);
    setReclaimMessage("");
    const result = await resolveClaimAttempt(
      storage,
      source,
      submit,
      () => walletAdapter.confirmActiveTestnetAccount(source),
    );
    setReclaimBusy(false);
    refreshSavedAttempts();
    if (!result.ok) {
      setReclaimMessage(result.message);
      return;
    }
    setReclaimMessage(
      result.value === "confirmed"
        ? "Take-back confirmed on Testnet by exact transaction hash."
        : result.value === "failed"
          ? "The take-back transaction failed on Testnet."
          : result.value === "expired"
            ? "Take-back claim expired without settling."
            : "Take-back result is uncertain. Check the saved hash again before retrying.",
    );
    if (result.value === "confirmed") void loadSentList();
  }

  return (
    <section
      className="workspace-card"
      aria-label="Refundable payments"
      data-testid="refundable-payments-panel"
    >
      <div className="card-heading">
        <div>
          <p className="card-kicker">REFUNDABLE PAYMENT · CLAIMABLE BALANCE</p>
          <h2>Send a payment you can take back if unclaimed</h2>
        </div>
      </div>

      <p>
        Creates a Stellar Testnet claimable balance with two claimants: the recipient can claim
        until your chosen deadline, and you can take it back at or after that deadline if it is
        still unclaimed. The recipient can still claim until the deadline. Stellar checks deadlines
        using the ledger close time, not your device&apos;s clock.
      </p>

      {!source ? (
        <p role="status">Connect a Stellar Testnet wallet to send or view refundable payments.</p>
      ) : (
        <>
          <form className="draft-form" noValidate onSubmit={(event) => void handleBuildPreview(event)}>
            <label htmlFor="refundable-recipient">Recipient public G-address</label>
            <input
              id="refundable-recipient"
              autoComplete="off"
              spellCheck={false}
              placeholder="G…"
              value={recipient}
              onChange={(event) => setRecipient(event.target.value)}
            />

            <label htmlFor="refundable-asset">Asset</label>
            <select
              id="refundable-asset"
              value={selectedKey}
              onChange={(event) => setSelectedKey(event.target.value)}
            >
              {assets.map((asset) => {
                const key = assetKey(asset);
                return (
                  <option key={key} value={key}>
                    {asset.type === "native" ? "XLM (native)" : `${asset.code} (${asset.issuer})`}
                  </option>
                );
              })}
            </select>

            <label htmlFor="refundable-amount">Amount ({currentAsset.code})</label>
            <input
              id="refundable-amount"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />

            <label htmlFor="refundable-deadline-preset">Recipient can claim until</label>
            <select
              id="refundable-deadline-preset"
              value={deadlinePreset}
              onChange={(event) => setDeadlinePreset(event.target.value as DeadlinePreset)}
            >
              <option value="1h">1 hour from now</option>
              <option value="24h">24 hours from now</option>
              <option value="7d">7 days from now</option>
              <option value="custom">Custom date and time</option>
            </select>

            {deadlinePreset === "custom" && (
              <>
                <label htmlFor="refundable-deadline-custom">Claim deadline (your local time)</label>
                <input
                  id="refundable-deadline-custom"
                  type="datetime-local"
                  value={customDeadline}
                  onChange={(event) => setCustomDeadline(event.target.value)}
                />
              </>
            )}

            <p className="field-help">
              Creating a claimable balance locks a small XLM reserve (two base reserves) until the
              balance is claimed or taken back.
            </p>

            <button
              type="submit"
              className="create-draft-button"
              disabled={sendBusy || !!attempt}
            >
              {sendBusy ? "Building refundable preview…" : "Review refundable payment"}
            </button>
          </form>

          {sendError && (
            <p className="field-error" role="alert">
              {sendError}
            </p>
          )}
          {sendMessage && <p role="status">{sendMessage}</p>}

          {preview && (() => {
            const deadlineFmt = formatDeadlineLocalAndUtc(preview.deadlineEpoch);
            return (
              <section
                aria-label="Review refundable payment"
                data-testid="refundable-preview"
                style={{ borderTop: "1px solid var(--line)", paddingTop: "12px", marginTop: "12px" }}
              >
                <h3>Review refundable payment · Not signed · Not submitted</h3>
                <dl className="sent-request-details">
                  <div>
                    <dt>Recipient (can claim before deadline)</dt>
                    <dd>
                      <code>{preview.recipient}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Sender (can take back at or after deadline)</dt>
                    <dd>
                      <code>{preview.source}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Amount</dt>
                    <dd>
                      <SensitiveAmount value={preview.amount} unit={preview.asset.code} />
                    </dd>
                  </div>
                  {preview.asset.type === "issued" && (
                    <div>
                      <dt>Asset issuer</dt>
                      <dd>
                        <code>{preview.asset.issuer}</code>
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Claim deadline (your time zone)</dt>
                    <dd>
                      <strong>{deadlineFmt.local}</strong> (UTC: {deadlineFmt.utc}). Stellar checks
                      this time when the ledger closes, not on your clock.
                    </dd>
                  </div>
                  <div>
                    <dt>Locked XLM reserve</dt>
                    <dd data-testid="refundable-locked-reserve">
                      <strong>{preview.lockedReserveXlm} XLM</strong> (2 base reserves locked until
                      claimed or taken back; spendable observed: {preview.spendableXlm} XLM)
                    </dd>
                  </div>
                  <div>
                    <dt>Maximum network fee bid</dt>
                    <dd>{preview.feeStroops} stroops</dd>
                  </div>
                  <div>
                    <dt>Transaction hash</dt>
                    <dd>
                      <code>{preview.transactionHash}</code>
                    </dd>
                  </div>
                </dl>

                <div data-testid="refundable-inspector">
                  <h4>Transaction inspector breakdown (decoded from XDR)</h4>
                  {preview.inspection.operations.map((op) => (
                    <div key={op.index}>
                      <p>
                        <strong>{op.type}</strong> — {op.explanation}
                      </p>
                      <ul>
                        {op.fields.map((field) => (
                          <li key={field.name}>
                            <strong>{field.name}:</strong> {field.value}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>

                {!review ? (
                  <div className="draft-form">
                    <label>
                      <input
                        type="checkbox"
                        checked={acknowledged}
                        onChange={(event) => setAcknowledged(event.target.checked)}
                      />{" "}
                      I reviewed the claimants, deadline, locked {preview.lockedReserveXlm} XLM
                      reserve, and fee. I understand the recipient can still claim until the
                      deadline.
                    </label>
                    <button
                      type="button"
                      className="refresh-button"
                      disabled={!acknowledged}
                      onClick={handleConfirmReview}
                    >
                      Confirm refundable review
                    </button>
                  </div>
                ) : (
                  <div className="draft-form">
                    <p>Review confirmed. Signing does not submit the transaction.</p>
                    <button
                      type="button"
                      className="create-draft-button"
                      disabled={sendBusy || !!attempt}
                      onClick={() => void handleSign()}
                    >
                      {sendBusy ? `Waiting for ${walletAdapter.name}…` : `Sign refundable payment in ${walletAdapter.name}`}
                    </button>
                  </div>
                )}
              </section>
            );
          })()}

          {attemptError && (
            <p className="field-error" role="alert">
              {attemptError}
            </p>
          )}

          {attempt && (
            <section
              aria-label="Saved refundable payment attempt"
              data-testid="refundable-saved-attempt"
              style={{ borderTop: "1px solid var(--line)", paddingTop: "12px", marginTop: "12px" }}
            >
              <h3>
                Saved refundable payment ·{" "}
                {outcome?.status === "confirmed"
                  ? "Confirmed on Testnet"
                  : outcome?.status === "failed"
                    ? "Failed on Testnet"
                    : outcome?.status === "expired"
                      ? "Expired"
                      : attempt.broadcastRequested
                        ? "Submission requested · Unverified"
                        : "Signed · Not submitted"}
              </h3>
              <p>
                <SensitiveAmount value={attempt.amount} unit={attempt.asset.code} /> for{" "}
                <code>{attempt.recipient}</code>
              </p>
              <p>
                Hash: <code>{attempt.transactionHash}</code>
              </p>
              <div className="sent-request-actions">
                <button
                  type="button"
                  className="refresh-button"
                  disabled={sendBusy}
                  onClick={() => void handleAttemptAction(false)}
                >
                  Check exact hash
                </button>
                {outcome?.status !== "confirmed" &&
                  outcome?.status !== "failed" &&
                  outcome?.status !== "expired" && (
                    <button
                      type="button"
                      className="create-draft-button"
                      disabled={sendBusy}
                      onClick={() => void handleAttemptAction(true)}
                    >
                      Submit refundable payment
                    </button>
                  )}
                {(outcome?.status === "confirmed" ||
                  outcome?.status === "failed" ||
                  outcome?.status === "expired") && (
                  <button
                    type="button"
                    className="refresh-button"
                    disabled={sendBusy}
                    onClick={() => void handleClearAttempt()}
                  >
                    Clear resolved attempt
                  </button>
                )}
              </div>
            </section>
          )}

          <section
            aria-label="My sent refundable payments"
            data-testid="sent-refundable-list"
            style={{ borderTop: "1px solid var(--line)", paddingTop: "16px", marginTop: "16px" }}
          >
            <h3>My sent refundable payments</h3>
            <p>
              Shows refundable payments created by this account as waiting, claimed, or ready to
              take back. Until the deadline passes, the recipient can still claim.
            </p>
            <button
              type="button"
              className="refresh-button"
              disabled={listLoading}
              onClick={() => void loadSentList()}
            >
              {listLoading ? "Loading sent refundable payments…" : "Load my sent refundable payments"}
            </button>
            {listMessage && <p role="status">{listMessage}</p>}

            {sentList.length > 0 && (
              <ol className="sent-requests-list">
                {sentList.map((item) => {
                  const deadlineFmt = formatDeadlineLocalAndUtc(item.deadlineEpoch);
                  const statusLabel =
                    item.status === "waiting"
                      ? "Waiting"
                      : item.status === "claimed"
                        ? "Claimed"
                        : "Ready to take back";
                  return (
                    <li
                      key={item.balanceId}
                      className="sent-request-item"
                      data-testid="sent-refundable-item"
                      data-status={item.status}
                    >
                      <div className="sent-request-head">
                        <h4>
                          <SensitiveAmount value={item.amount} unit={item.asset.code} />
                        </h4>
                        <span className="sent-request-badge">{statusLabel}</span>
                      </div>
                      <dl className="sent-request-details">
                        <div>
                          <dt>Recipient</dt>
                          <dd>
                            <code>{item.recipient}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>Balance ID</dt>
                          <dd>
                            <code>{item.balanceId}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>Deadline (your time zone)</dt>
                          <dd>
                            {deadlineFmt.local} (UTC: {deadlineFmt.utc})
                          </dd>
                        </div>
                      </dl>
                      {item.status === "waiting" && (
                        <p className="field-help">
                          The recipient can still claim until the deadline.
                        </p>
                      )}
                      {item.status !== "claimed" && (
                        <button
                          type="button"
                          className="refresh-button"
                          disabled={reclaimBusy || !!reclaimSavedHash}
                          onClick={() => void handleTakeBack(item)}
                        >
                          Take back
                        </button>
                      )}
                      {takeBackReason[item.balanceId] && (
                        <p className="field-error" role="alert">
                          {takeBackReason[item.balanceId]}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}

            {reclaimPreview && (
              <section aria-label="Review take-back claim" data-testid="take-back-review">
                <h4>Review take-back claim · Testnet</h4>
                <p>Uses the standard claim flow (#91). Not signed · Not submitted.</p>
                <dl className="sent-request-details">
                  <div>
                    <dt>Balance ID</dt>
                    <dd>
                      <code>{reclaimPreview.balance.id}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Amount</dt>
                    <dd>
                      {reclaimPreview.balance.amount} {reclaimPreview.balance.asset.code}
                    </dd>
                  </div>
                  <div>
                    <dt>Operation</dt>
                    <dd>claimClaimableBalance</dd>
                  </div>
                  <div>
                    <dt>Fee bid</dt>
                    <dd>{reclaimPreview.fee} stroops</dd>
                  </div>
                  <div>
                    <dt>Transaction hash</dt>
                    <dd>
                      <code>{reclaimPreview.hash}</code>
                    </dd>
                  </div>
                </dl>
                <label>
                  <input
                    type="checkbox"
                    checked={reclaimApproved}
                    onChange={(event) => setReclaimApproved(event.target.checked)}
                  />{" "}
                  I reviewed this exact take-back claim and fee.
                </label>
                <button
                  type="button"
                  className="create-draft-button"
                  disabled={reclaimBusy || !reclaimApproved}
                  onClick={() => void handleSignTakeBack()}
                >
                  Sign take-back in {walletAdapter.name}
                </button>
              </section>
            )}

            {reclaimSavedHash && (
              <section aria-label="Saved take-back claim" data-testid="take-back-saved">
                <h4>Saved take-back claim</h4>
                <p>
                  <code>{reclaimSavedHash}</code>
                </p>
                <div className="sent-request-actions">
                  <button
                    type="button"
                    className="create-draft-button"
                    disabled={reclaimBusy}
                    onClick={() => void handleResolveTakeBack(true)}
                  >
                    Submit take-back
                  </button>
                  <button
                    type="button"
                    className="refresh-button"
                    disabled={reclaimBusy}
                    onClick={() => void handleResolveTakeBack(false)}
                  >
                    Check take-back result
                  </button>
                </div>
              </section>
            )}

            {reclaimMessage && <p role="status">{reclaimMessage}</p>}
          </section>
        </>
      )}
    </section>
  );
}
