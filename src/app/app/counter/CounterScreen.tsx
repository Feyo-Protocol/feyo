"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PaymentQr } from "@/components/payment/PaymentQr";
import {
  applyIncomingCounterPayments,
  buildCounterRequestUrl,
  cancelSale,
  createCounterSale,
  EMPTY_COUNTER_STATE,
  exportDailySalesCsv,
  formatCounterAsset,
  loadCounterState,
  markSaleUnverified,
  markSaleVerified,
  saveCounterState,
  summarizeDailySales,
  type CounterAsset,
  type CounterConfig,
  type CounterPaymentCandidate,
  type CounterState,
} from "@/lib/payments/counter";
import { parsePaymentAmount } from "@/lib/payments/money";
import { isIssuedRequestAsset } from "@/lib/payments/request";
import {
  isValidStellarDestinationAddress,
  isValidStellarPublicKey,
  parseStellarDestination,
} from "@/lib/stellar/address";
import { fetchIncomingPayments, type IncomingPayment } from "@/lib/stellar/incoming-payments";
import {
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
} from "@/lib/stellar/payment-verification";
import { createPaymentWatcher } from "@/lib/stellar/payment-watcher";

type ConnectionStatus = "watching" | "disconnected" | "idle";
type ActiveTab = "counter" | "summary";

function toCounterCandidate(payment: IncomingPayment): CounterPaymentCandidate | null {
  const parsedAmount = parsePaymentAmount(payment.amount);
  if (!parsedAmount.ok) return null;
  const asset: CounterAsset =
    payment.asset.type === "native"
      ? "XLM"
      : { code: payment.asset.code, issuer: payment.asset.issuer };
  return {
    operationId: payment.operationId,
    transactionHash: payment.transactionHash.toLowerCase(),
    source: payment.from,
    destination: payment.to,
    amountStroops: parsedAmount.value.minorUnits.toString(),
    asset,
    createdAt: payment.createdAt,
  };
}

export function CounterScreen() {
  const [state, setState] = useState<CounterState>(EMPTY_COUNTER_STATE);
  const [hydrated, setHydrated] = useState(false);
  const [tab, setTab] = useState<ActiveTab>("counter");
  const [editingSetup, setEditingSetup] = useState(false);

  const [recipientInput, setRecipientInput] = useState("");
  const [assetType, setAssetType] = useState<"native" | "issued">("native");
  const [assetCodeInput, setAssetCodeInput] = useState("");
  const [assetIssuerInput, setAssetIssuerInput] = useState("");
  const [setupError, setSetupError] = useState<string | null>(null);

  const [amountInput, setAmountInput] = useState("");
  const [saleError, setSaleError] = useState<string | null>(null);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("idle");
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [reconnectTick, setReconnectTick] = useState(0);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const loaded = loadCounterState();
      setState(loaded);
      if (loaded.config) {
        setRecipientInput(loaded.config.recipient);
        if (isIssuedRequestAsset(loaded.config.asset)) {
          setAssetType("issued");
          setAssetCodeInput(loaded.config.asset.code);
          setAssetIssuerInput(loaded.config.asset.issuer);
        } else {
          setAssetType("native");
        }
      } else {
        setEditingSetup(true);
      }
      setHydrated(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    saveCounterState(state);
  }, [state, hydrated]);

  const activeSale = useMemo(
    () => state.sales.find((s) => s.id === state.activeSaleId) ?? null,
    [state.sales, state.activeSaleId],
  );

  const dailySummary = useMemo(() => summarizeDailySales(state.sales), [state.sales]);

  const qrUrl = useMemo(() => {
    if (!activeSale) return null;
    const origin = typeof window !== "undefined" ? window.location.origin : "https://feyo.app";
    const built = buildCounterRequestUrl(activeSale, origin);
    return built.ok ? built.url : null;
  }, [activeSale]);

  useEffect(() => {
    const onOffline = () => {
      setConnectionStatus("disconnected");
      setConnectionError("Connection lost — device is offline. Live watching paused.");
    };
    const onOnline = () => {
      setConnectionError(null);
      setReconnectTick((n) => n + 1);
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let stopWatching: (() => void) | undefined;
    const connect = (): (() => void) | undefined => {
      if (!hydrated || !activeSale || activeSale.state !== "waiting") {
        setConnectionStatus("idle");
        return;
      }

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setConnectionStatus("disconnected");
        setConnectionError("Connection lost — device is offline. Live watching paused.");
        return;
      }

      const parsedDestination = parseStellarDestination(activeSale.recipient);
      if (!parsedDestination) {
        setConnectionStatus("disconnected");
        setConnectionError("Invalid recipient address.");
        return;
      }

      const baseAccount = parsedDestination.baseAddress;
      const controller = new AbortController();
      setConnectionStatus("watching");
      setConnectionError(null);

      const watcher = createPaymentWatcher({
        intervalMs: 4_000,
        maxIntervalMs: 15_000,
        read: async (cursor) => {
          const result = await fetchIncomingPayments(baseAccount, {
            cursor,
            signal: controller.signal,
          });
          if (!result.ok) {
            setConnectionStatus("disconnected");
            setConnectionError(`Connection lost — ${result.error.message}`);
          } else {
            setConnectionStatus("watching");
            setConnectionError(null);
          }
          return result;
        },
        onNewPayments: (payments) => {
          const candidates = payments
            .map(toCounterCandidate)
            .filter((c): c is CounterPaymentCandidate => c !== null);
          if (candidates.length === 0) return;
          setState((prev) => applyIncomingCounterPayments(prev, candidates).state);
        },
      });

      watcher.start();
      return () => {
        controller.abort();
        watcher.stop();
      };
    };
    queueMicrotask(() => {
      if (active) stopWatching = connect();
    });
    return () => {
      active = false;
      stopWatching?.();
    };
  }, [hydrated, activeSale?.id, activeSale?.state, activeSale?.recipient, reconnectTick]);

  const handleSaveSetup = (e: React.FormEvent) => {
    e.preventDefault();
    const recipient = recipientInput.trim();
    if (!isValidStellarDestinationAddress(recipient)) {
      setSetupError("Enter a valid Stellar Testnet G... or M... address.");
      return;
    }
    let asset: CounterAsset = "XLM";
    if (assetType === "issued") {
      const code = assetCodeInput.trim();
      const issuer = assetIssuerInput.trim();
      if (!/^[A-Za-z0-9]{1,12}$/.test(code) || code.toUpperCase() === "XLM") {
        setSetupError("Enter a valid issued asset code (1-12 letters/digits, not XLM).");
        return;
      }
      if (!isValidStellarPublicKey(issuer)) {
        setSetupError("Enter a valid Stellar G... issuer address.");
        return;
      }
      asset = { code, issuer };
    }
    const config: CounterConfig = { recipient, asset };
    setState((prev) => ({ ...prev, config }));
    setSetupError(null);
    setEditingSetup(false);
  };

  const handleKeyPress = (key: string) => {
    setSaleError(null);
    if (key === "BACK") {
      setAmountInput((prev) => prev.slice(0, -1));
      return;
    }
    if (key === ".") {
      setAmountInput((prev) => (prev.includes(".") ? prev : prev === "" ? "0." : `${prev}.`));
      return;
    }
    setAmountInput((prev) => {
      const next = prev === "0" ? key : `${prev}${key}`;
      const [, dec] = next.split(".");
      if (dec && dec.length > 7) return prev;
      return next;
    });
  };

  const handleShowQr = () => {
    if (!state.config) {
      setEditingSetup(true);
      return;
    }
    const created = createCounterSale(state.config, amountInput);
    if (!created.ok) {
      setSaleError(created.message);
      return;
    }
    setSaleError(null);
    setVerifyMessage(null);
    setState((prev) => ({
      ...prev,
      activeSaleId: created.sale.id,
      sales: [created.sale, ...prev.sales],
    }));
  };

  const handleCheckLedger = useCallback(async () => {
    if (!activeSale || activeSale.state !== "possible_match" || !activeSale.candidate) return;
    setVerifying(true);
    setVerifyMessage(null);

    const candidate = activeSale.candidate;
    const isIssued = isIssuedRequestAsset(activeSale.asset);
    const prepared = prepareTestnetPaymentVerification({
      transactionHash: candidate.transactionHash,
      source: candidate.source,
      destination: activeSale.recipient,
      amount: activeSale.amount,
      assetType: isIssued ? "issued" : "native",
      assetCode: isIssued ? activeSale.asset.code : "XLM",
      issuer: isIssued ? activeSale.asset.issuer : "",
    });

    if (!prepared.ok) {
      setVerifyMessage(prepared.issues[0]?.message ?? "Could not prepare ledger check.");
      setVerifying(false);
      return;
    }

    const result = await verifyTestnetPaymentWithTimeout(prepared.expected);
    setVerifying(false);

    if (result.status === "verified") {
      setState((prev) =>
        markSaleVerified(prev, activeSale.id, {
          verifiedAt: result.evidence.verifiedAt,
          ledger: result.evidence.ledger,
        }),
      );
      setVerifyMessage(null);
    } else if (result.status === "unavailable") {
      setConnectionStatus("disconnected");
      setConnectionError("Connection lost — could not reach Testnet Horizon to verify.");
      setVerifyMessage(result.message);
    } else {
      setVerifyMessage(result.message);
    }
  }, [activeSale]);

  const handleNewSale = () => {
    setAmountInput("");
    setVerifyMessage(null);
    setState((prev) => ({ ...prev, activeSaleId: null }));
  };

  const handleLeaveUnverified = () => {
    if (!activeSale) return;
    setState((prev) => ({
      ...markSaleUnverified(prev, activeSale.id),
      activeSaleId: null,
    }));
    setAmountInput("");
  };

  const handleCancelSale = () => {
    if (!activeSale) return;
    setState((prev) => cancelSale(prev, activeSale.id));
    setAmountInput("");
  };

  const handleExportCsv = () => {
    const csv = exportDailySalesCsv(state.sales);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `feyo-sales-${dailySummary.dateKey}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main style={{ maxWidth: 440, margin: "0 auto", padding: "16px 14px 32px" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
        <h1 style={{ fontSize: "1.25rem", margin: 0 }}>Sales Counter (Testnet)</h1>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            type="button"
            onClick={() => setTab("counter")}
            aria-pressed={tab === "counter"}
            style={{ padding: "6px 10px", fontWeight: tab === "counter" ? 700 : 400 }}
          >
            Counter
          </button>
          <button
            type="button"
            onClick={() => setTab("summary")}
            aria-pressed={tab === "summary"}
            style={{ padding: "6px 10px", fontWeight: tab === "summary" ? 700 : 400 }}
          >
            Today ({dailySummary.sales.length})
          </button>
        </div>
      </header>

      {tab === "summary" ? (
        <section aria-label="Daily summary">
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 14 }}>
            <div style={{ border: "1px solid currentColor", borderRadius: 8, padding: 10 }}>
              <div style={{ fontSize: "0.75rem" }}>Verified</div>
              <strong>{dailySummary.verified.totalFormatted}</strong>
              <div style={{ fontSize: "0.75rem" }}>{dailySummary.verified.count} sales</div>
            </div>
            <div style={{ border: "1px solid currentColor", borderRadius: 8, padding: 10 }}>
              <div style={{ fontSize: "0.75rem" }}>Unverified</div>
              <strong>{dailySummary.unverified.totalFormatted}</strong>
              <div style={{ fontSize: "0.75rem" }}>{dailySummary.unverified.count} sales</div>
            </div>
            <div style={{ border: "1px solid currentColor", borderRadius: 8, padding: 10 }}>
              <div style={{ fontSize: "0.75rem" }}>Cancelled</div>
              <strong>{dailySummary.cancelled.totalFormatted}</strong>
              <div style={{ fontSize: "0.75rem" }}>{dailySummary.cancelled.count} sales</div>
            </div>
          </div>

          <button type="button" onClick={handleExportCsv} style={{ width: "100%", padding: 12, marginBottom: 14 }}>
            Export today&apos;s CSV
          </button>

          {dailySummary.sales.length === 0 ? (
            <p>No sales recorded today.</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 8 }}>
              {dailySummary.sales.map((sale) => (
                <li
                  key={sale.id}
                  style={{
                    border: "1px solid currentColor",
                    borderRadius: 8,
                    padding: 10,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <div>
                    <strong>
                      {sale.amount} {formatCounterAsset(sale.asset)}
                    </strong>
                    <div style={{ fontSize: "0.75rem" }}>
                      {new Date(sale.createdAt).toLocaleTimeString()}
                    </div>
                  </div>
                  <span style={{ fontSize: "0.8rem", fontWeight: 600 }}>{sale.state}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section aria-label="Counter">
          {state.config && !editingSetup ? (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                fontSize: "0.8rem",
                marginBottom: 12,
                padding: "6px 10px",
                border: "1px solid currentColor",
                borderRadius: 8,
              }}
            >
              <span>
                {formatCounterAsset(state.config.asset)} → {state.config.recipient.slice(0, 6)}…
                {state.config.recipient.slice(-4)}
              </span>
              <button type="button" onClick={() => setEditingSetup(true)} disabled={Boolean(activeSale)}>
                Edit
              </button>
            </div>
          ) : (
            <form onSubmit={handleSaveSetup} style={{ display: "grid", gap: 10, marginBottom: 16 }}>
              <label>
                Recipient Testnet address
                <input
                  type="text"
                  value={recipientInput}
                  onChange={(e) => setRecipientInput(e.target.value)}
                  placeholder="G..."
                  required
                  style={{ width: "100%", padding: 10, marginTop: 4 }}
                />
              </label>
              <label>
                Asset
                <select
                  value={assetType}
                  onChange={(e) => setAssetType(e.target.value as "native" | "issued")}
                  style={{ width: "100%", padding: 10, marginTop: 4 }}
                >
                  <option value="native">XLM (Testnet native)</option>
                  <option value="issued">Issued Testnet asset</option>
                </select>
              </label>
              {assetType === "issued" && (
                <>
                  <label>
                    Asset code
                    <input
                      type="text"
                      value={assetCodeInput}
                      onChange={(e) => setAssetCodeInput(e.target.value)}
                      placeholder="USDC"
                      required
                      style={{ width: "100%", padding: 10, marginTop: 4 }}
                    />
                  </label>
                  <label>
                    Asset issuer
                    <input
                      type="text"
                      value={assetIssuerInput}
                      onChange={(e) => setAssetIssuerInput(e.target.value)}
                      placeholder="G..."
                      required
                      style={{ width: "100%", padding: 10, marginTop: 4 }}
                    />
                  </label>
                </>
              )}
              {setupError && <p role="alert">{setupError}</p>}
              <button type="submit" style={{ padding: 12, fontWeight: 700 }}>
                Save counter settings
              </button>
            </form>
          )}

          {!activeSale && state.config && !editingSetup && (
            <div>
              <div
                aria-label="Entered amount"
                style={{
                  fontSize: "2.25rem",
                  fontWeight: 700,
                  textAlign: "right",
                  padding: "14px 12px",
                  border: "1px solid currentColor",
                  borderRadius: 10,
                  marginBottom: 12,
                }}
              >
                {amountInput || "0"} {formatCounterAsset(state.config.asset)}
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 12 }}>
                {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "BACK"].map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleKeyPress(key)}
                    style={{ padding: "18px 0", fontSize: "1.25rem", fontWeight: 600 }}
                  >
                    {key === "BACK" ? "⌫" : key}
                  </button>
                ))}
              </div>

              {saleError && <p role="alert">{saleError}</p>}

              <button
                type="button"
                onClick={handleShowQr}
                disabled={!amountInput}
                style={{ width: "100%", padding: 16, fontSize: "1.1rem", fontWeight: 700 }}
              >
                Show QR
              </button>
            </div>
          )}

          {activeSale && (
            <div style={{ display: "grid", gap: 12, textAlign: "center" }}>
              <div style={{ fontSize: "1.75rem", fontWeight: 700 }}>
                {activeSale.amount} {formatCounterAsset(activeSale.asset)}
              </div>

              {qrUrl && activeSale.state !== "verified" && (
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <PaymentQr
                    value={qrUrl}
                    label={`Payment QR for ${activeSale.amount} ${formatCounterAsset(activeSale.asset)}`}
                  />
                </div>
              )}

              {activeSale.state === "waiting" && connectionStatus === "disconnected" && (
                <div role="alert" style={{ padding: 12, border: "2px solid currentColor", borderRadius: 8 }}>
                  <strong>Connection lost</strong>
                  <p style={{ margin: "6px 0" }}>{connectionError ?? "Live watching is paused."}</p>
                  <button type="button" onClick={() => setReconnectTick((n) => n + 1)} style={{ padding: "8px 14px" }}>
                    Reconnect
                  </button>
                </div>
              )}

              {activeSale.state === "waiting" && connectionStatus !== "disconnected" && (
                <p aria-live="polite">Waiting for Testnet payment…</p>
              )}

              {activeSale.state === "possible_match" && (
                <div role="status" style={{ padding: 12, border: "2px solid currentColor", borderRadius: 8 }}>
                  <strong>Possible match</strong>
                  <p style={{ margin: "6px 0", fontSize: "0.85rem" }}>
                    A matching Testnet payment appeared. Check the ledger before handing over goods.
                  </p>
                  {verifyMessage && <p role="alert">{verifyMessage}</p>}
                  <button
                    type="button"
                    onClick={() => void handleCheckLedger()}
                    disabled={verifying}
                    style={{ width: "100%", padding: 14, fontWeight: 700 }}
                  >
                    {verifying ? "Checking ledger…" : "Check ledger"}
                  </button>
                </div>
              )}

              {activeSale.state === "verified" && (
                <div role="status" style={{ padding: 12, border: "2px solid currentColor", borderRadius: 8 }}>
                  <strong>Verified</strong>
                  <p style={{ margin: "6px 0", fontSize: "0.85rem" }}>
                    Confirmed on Stellar Testnet ledger #{activeSale.verifiedLedger}.
                  </p>
                  <button type="button" onClick={handleNewSale} style={{ width: "100%", padding: 14, fontWeight: 700 }}>
                    New sale
                  </button>
                </div>
              )}

              {activeSale.state !== "verified" && (
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" onClick={handleLeaveUnverified} style={{ flex: 1, padding: 10 }}>
                    Save as unverified
                  </button>
                  <button type="button" onClick={handleCancelSale} style={{ flex: 1, padding: 10 }}>
                    Cancel sale
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </main>
  );
}