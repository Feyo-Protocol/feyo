"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { isIssuedRequestAsset } from "@/lib/payments/request";
import {
  applyKeypadInput,
  assignIncomingPaymentsToSales,
  buildDailySummaryCsv,
  cancelSale,
  counterAssetCode,
  createCounterSale,
  createCounterSetup,
  localDayKey,
  markSaleUnverified,
  prepareSaleVerification,
  readCounterSales,
  readCounterSetup,
  rejectSaleMatch,
  saleRequestFragment,
  saleStateLabel,
  summarizeDailySales,
  updateSaleCheckpoint,
  verifySaleWithEvidence,
  writeCounterSales,
  writeCounterSetup,
  type CounterSale,
  type CounterSetup,
  type DailySummaryBucket,
} from "@/lib/payments/sales-counter";
import { parseStellarDestination } from "@/lib/stellar/address";
import { fetchIncomingPayments, type IncomingPayment } from "@/lib/stellar/incoming-payments";
import { STELLAR_TESTNET_HORIZON_URL } from "@/lib/stellar/network";
import { verifyTestnetPaymentWithTimeout } from "@/lib/stellar/payment-verification";
import { createPaymentWatcher, type PaymentWatcher } from "@/lib/stellar/payment-watcher";

const emptySubscribe = () => () => {};
const KEYPAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "backspace"] as const;

type ConnectionStatus = "idle" | "watching" | "lost";

function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function shortAddress(address: string): string {
  if (address.length <= 16) return address;
  return `${address.slice(0, 6)}…${address.slice(-6)}`;
}

function BucketTotalList({ bucket }: { bucket: DailySummaryBucket }) {
  if (bucket.totalsByAsset.length === 0) {
    return <p className="counter-summary-empty">0</p>;
  }
  return (
    <ul className="counter-summary-totals">
      {bucket.totalsByAsset.map((entry) => (
        <li key={entry.assetKey}>
          <strong>
            <SensitiveAmount value={entry.formattedTotal} unit={counterAssetCode(entry.asset)} />
          </strong>
          {isIssuedRequestAsset(entry.asset) && (
            <small className="field-help">Issuer {shortAddress(entry.asset.issuer)}</small>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function SalesCounter() {
  const { hideBalances } = usePrivacySettings();
  const origin = useSyncExternalStore(emptySubscribe, () => window.location.origin, () => "");

  const [setup, setSetup] = useState<CounterSetup | null>(null);
  const [editingSetup, setEditingSetup] = useState(false);
  const [destinationInput, setDestinationInput] = useState("");
  const [assetType, setAssetType] = useState<"native" | "issued">("native");
  const [assetCode, setAssetCode] = useState("");
  const [assetIssuer, setAssetIssuer] = useState("");
  const [setupError, setSetupError] = useState("");

  const [amountInput, setAmountInput] = useState("");
  const [amountError, setAmountError] = useState("");

  const [sales, setSales] = useState<CounterSale[]>([]);
  const [activeSaleId, setActiveSaleId] = useState<string | null>(null);
  const [damagedData, setDamagedData] = useState(false);
  const [storageWarning, setStorageWarning] = useState("");

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("idle");
  const [connectionMessage, setConnectionMessage] = useState("");

  const [verifyingSaleId, setVerifyingSaleId] = useState<string | null>(null);
  const [verifyFeedback, setVerifyFeedback] = useState<{ saleId: string; tone: "ok" | "error"; message: string } | null>(null);

  const salesRef = useRef<CounterSale[]>([]);
  const activeSaleIdRef = useRef<string | null>(null);
  const latestCheckpointRef = useRef<string | undefined>(undefined);
  const watcherRef = useRef<PaymentWatcher | null>(null);
  const verifyControllerRef = useRef<AbortController | null>(null);

  const commitSales = useCallback((nextSales: CounterSale[], nextActiveId: string | null) => {
    salesRef.current = nextSales;
    activeSaleIdRef.current = nextActiveId;
    setSales(nextSales);
    setActiveSaleId(nextActiveId);
    const saved = writeCounterSales(typeof window !== "undefined" ? window.localStorage : undefined, nextSales, nextActiveId);
    setStorageWarning(saved ? "" : "Updated this tab, but browser storage could not save the sale.");
  }, []);

  useEffect(() => {
    const storage = typeof window !== "undefined" ? window.localStorage : undefined;
    const loadedSetup = readCounterSetup(storage);
    const loadedSales = readCounterSales(storage);
    queueMicrotask(() => {
      if (loadedSetup.setup) {
        setSetup(loadedSetup.setup);
        setDestinationInput(loadedSetup.setup.destination);
        if (isIssuedRequestAsset(loadedSetup.setup.asset)) {
          setAssetType("issued");
          setAssetCode(loadedSetup.setup.asset.code);
          setAssetIssuer(loadedSetup.setup.asset.issuer);
        } else {
          setAssetType("native");
          setAssetCode("");
          setAssetIssuer("");
        }
      }
      salesRef.current = loadedSales.sales;
      activeSaleIdRef.current = loadedSales.activeSaleId;
      setSales(loadedSales.sales);
      setActiveSaleId(loadedSales.activeSaleId);
      setDamagedData(loadedSetup.damaged || loadedSales.damaged);
    });
  }, []);

  useEffect(() => {
    return () => {
      verifyControllerRef.current?.abort();
    };
  }, []);

  const activeSale = useMemo(
    () => (activeSaleId ? sales.find((item) => item.id === activeSaleId) ?? null : null),
    [sales, activeSaleId],
  );

  const shouldWatch = activeSale !== null && activeSale.state === "waiting";
  const watchDestination = activeSale?.destination ?? "";
  const watchBaseAddress = useMemo(
    () => (watchDestination ? parseStellarDestination(watchDestination)?.baseAddress ?? "" : ""),
    [watchDestination],
  );
  const watchSaleId = shouldWatch ? activeSale.id : null;

  // Watch incoming payments via existing payment-watcher.ts while a sale is waiting.
  useEffect(() => {
    if (!watchSaleId || !watchBaseAddress) {
      watcherRef.current = null;
      queueMicrotask(() => {
        setConnectionStatus("idle");
        setConnectionMessage("");
      });
      return;
    }

    const controller = new AbortController();
    let stream: EventSource | null = null;
    let disposed = false;
    const initialCheckpoint = salesRef.current.find((item) => item.id === watchSaleId)?.watchCheckpoint;

    const markLost = (message: string) => {
      if (disposed || controller.signal.aborted) return;
      setConnectionStatus("lost");
      setConnectionMessage(message);
    };

    const markWatching = () => {
      if (disposed || controller.signal.aborted) return;
      setConnectionStatus("watching");
      setConnectionMessage("");
    };

    const handleNewPayments = (payments: IncomingPayment[]) => {
      if (disposed || controller.signal.aborted || payments.length === 0) return;
      const result = assignIncomingPaymentsToSales(salesRef.current, payments);
      if (result.matchedSaleIds.length > 0) {
        commitSales(result.sales, activeSaleIdRef.current);
      }
    };

    const watcher = createPaymentWatcher({
      initialCheckpoint,
      intervalMs: 4_000,
      maxIntervalMs: 20_000,
      read: async (cursor) => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          markLost("Connection lost. Your device is offline — reconnect to check for payments.");
          return {
            ok: false,
            error: { code: "unavailable", message: "Browser is offline." },
          };
        }
        const res = await fetchIncomingPayments(watchBaseAddress, {
          cursor,
          limit: 50,
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted) return res;
        if (!res.ok) {
          if (res.error.code === "unfunded_account") {
            markLost("Connection issue: this Testnet account is not funded yet, so Horizon has no payment stream.");
          } else if (res.error.code === "rate_limited") {
            markLost("Connection interrupted: Stellar Testnet Horizon is rate limiting requests. Retry in a moment.");
          } else {
            markLost("Connection lost. Cannot reach Stellar Testnet Horizon — do not assume payment arrived.");
          }
          return res;
        }
        markWatching();
        // Record a zero checkpoint when an account starts empty so a reload can catch the very first payment.
        if (
          !cursor &&
          res.value.payments.length === 0 &&
          latestCheckpointRef.current === undefined
        ) {
          latestCheckpointRef.current = "0";
          const updated = updateSaleCheckpoint(salesRef.current, watchSaleId, "0");
          commitSales(updated, activeSaleIdRef.current);
        }
        return res;
      },
      onCheckpoint: (id) => {
        if (disposed || controller.signal.aborted) return;
        latestCheckpointRef.current = id;
        const updated = updateSaleCheckpoint(salesRef.current, watchSaleId, id);
        commitSales(updated, activeSaleIdRef.current);
      },
      onNewPayments: handleNewPayments,
    });

    watcherRef.current = watcher;

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      queueMicrotask(() => markLost("Connection lost. Your device is offline — reconnect to check for payments."));
    } else {
      queueMicrotask(() => markWatching());
    }
    watcher.start();

    if (typeof EventSource !== "undefined") {
      try {
        stream = new EventSource(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${watchBaseAddress}/payments?cursor=now&order=asc`);
        stream.onmessage = () => watcher.refresh();
        stream.onerror = () => {
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            markLost("Connection lost. Your device is offline — reconnect to check for payments.");
          }
        };
      } catch {
        // Polling via createPaymentWatcher continues even if EventSource cannot be created.
      }
    }

    const onOffline = () => markLost("Connection lost. Your device is offline — reconnect to check for payments.");
    const onOnline = () => {
      markWatching();
      watcher.refresh();
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);

    return () => {
      disposed = true;
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      watcher.stop();
      watcherRef.current = null;
      stream?.close();
      controller.abort();
    };
  }, [watchSaleId, watchBaseAddress, commitSales]);

  function handleSaveSetup(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSetupError("");
    const result = createCounterSetup(
      destinationInput,
      assetType === "native" ? "XLM" : { code: assetCode, issuer: assetIssuer },
    );
    if (!result.ok) {
      setSetupError(result.message);
      return;
    }
    setSetup(result.setup);
    setEditingSetup(false);
    latestCheckpointRef.current = undefined;
    const saved = writeCounterSetup(window.localStorage, result.setup);
    setStorageWarning(saved ? "" : "Saved counter setup in this tab, but browser storage could not persist it.");
    if (saved) setDamagedData(false);
  }

  function handleKeypadPress(key: string) {
    setAmountError("");
    setAmountInput((prev) => applyKeypadInput(prev, key));
  }

  function handleShowQr() {
    if (!setup) {
      setSetupError("Set your recipient address and asset first.");
      return;
    }
    setAmountError("");
    setVerifyFeedback(null);
    const created = createCounterSale(setup, amountInput, {
      watchCheckpoint: latestCheckpointRef.current,
    });
    if (!created.ok) {
      setAmountError(created.message);
      return;
    }
    const nextSales = [created.sale, ...salesRef.current];
    commitSales(nextSales, created.sale.id);
    setAmountInput("");
  }

  async function handleVerifySale(sale: CounterSale) {
    const prepared = prepareSaleVerification(sale);
    if (!prepared.ok) {
      setVerifyFeedback({
        saleId: sale.id,
        tone: "error",
        message: prepared.issues[0]?.message ?? "Cannot verify this payment.",
      });
      return;
    }
    verifyControllerRef.current?.abort();
    const controller = new AbortController();
    verifyControllerRef.current = controller;
    setVerifyingSaleId(sale.id);
    setVerifyFeedback(null);

    const result = await verifyTestnetPaymentWithTimeout(prepared.expected, {
      signal: controller.signal,
    });
    if (verifyControllerRef.current !== controller || controller.signal.aborted) return;
    verifyControllerRef.current = null;
    setVerifyingSaleId(null);

    if (result.status !== "verified") {
      setVerifyFeedback({
        saleId: sale.id,
        tone: "error",
        message: result.message,
      });
      return;
    }

    const applied = verifySaleWithEvidence(salesRef.current, sale.id, result.evidence);
    if (!applied.ok) {
      setVerifyFeedback({
        saleId: sale.id,
        tone: "error",
        message: applied.message,
      });
      return;
    }

    commitSales(applied.sales, activeSaleIdRef.current);
    setVerifyFeedback({
      saleId: sale.id,
      tone: "ok",
      message: `Verified on Testnet ledger ${result.evidence.ledger}.`,
    });
  }

  function handleRejectMatch(saleId: string) {
    setVerifyFeedback(null);
    const next = rejectSaleMatch(salesRef.current, saleId);
    commitSales(next, activeSaleIdRef.current);
  }

  function handleFinishUnverified(saleId: string) {
    verifyControllerRef.current?.abort();
    setVerifyingSaleId(null);
    setVerifyFeedback(null);
    const next = markSaleUnverified(salesRef.current, saleId);
    commitSales(next, activeSaleIdRef.current === saleId ? null : activeSaleIdRef.current);
  }

  function handleCancelSale(saleId: string) {
    verifyControllerRef.current?.abort();
    setVerifyingSaleId(null);
    setVerifyFeedback(null);
    const next = cancelSale(salesRef.current, saleId);
    commitSales(next, activeSaleIdRef.current === saleId ? null : activeSaleIdRef.current);
  }

  function handleNewSale() {
    setVerifyFeedback(null);
    commitSales(salesRef.current, null);
  }

  function handleRetryConnection() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setConnectionStatus("lost");
      setConnectionMessage("Connection lost. Your device is still offline — reconnect and try again.");
      return;
    }
    watcherRef.current?.refresh();
  }

  const todayKey = localDayKey();
  const dailySummary = useMemo(() => summarizeDailySales(sales, todayKey), [sales, todayKey]);

  function handleExportCsv() {
    const csv = buildDailySummaryCsv(salesRef.current, todayKey);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `feyo-testnet-counter-summary-${todayKey}.csv`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const activeQrUrl = useMemo(() => {
    if (!activeSale) return "";
    const fragment = saleRequestFragment(activeSale);
    return origin ? `${origin}/app/requests${fragment}` : `/app/requests${fragment}`;
  }, [activeSale, origin]);

  const activeCode = activeSale ? counterAssetCode(activeSale.asset) : setup ? counterAssetCode(setup.asset) : "XLM";

  return (
    <main className="workspace-shell counter-shell">
      <header className="workspace-nav">
        <Link className="workspace-brand" href="/">feyo</Link>
        <nav aria-label="Sales counter navigation">
          <Link href="/app">Payment workspace</Link>
          <Link href="/app/requests">Payment requests</Link>
          <Link href="/app/split">Split a bill</Link>
        </nav>
        <span className="network-pill">Stellar Testnet</span>
      </header>

      <section className="workspace-heading counter-heading">
        <div>
          <p className="workspace-eyebrow">Point of sale · Testnet only</p>
          <h1>Sales counter</h1>
          <p>Type an amount, show a full-screen QR code, watch for a possible match, and check the ledger before marking a sale verified.</p>
        </div>
      </section>

      {damagedData && (
        <p className="reliability-warning" role="alert">
          Some saved counter data was damaged and could not be read. You can still configure the counter and take new sales.
        </p>
      )}
      {storageWarning && (
        <p className="field-error" role="alert">{storageWarning}</p>
      )}

      {/* Active full-screen sale view */}
      {activeSale && (
        <PanelBoundary title="Active counter sale">
          <section
            className="workspace-card counter-fullscreen-sale"
            aria-labelledby="active-sale-title"
            data-testid="counter-active-sale"
            data-state={activeSale.state}
          >
            <div className="counter-sale-header">
              <div>
                <p className="card-kicker">ACTIVE SALE · TESTNET ONLY</p>
                <h2 id="active-sale-title" className="counter-sale-amount">
                  <SensitiveAmount value={activeSale.amount} unit={activeCode} />
                </h2>
                {isIssuedRequestAsset(activeSale.asset) && (
                  <p className="field-help">Issuer: <code>{activeSale.asset.issuer}</code></p>
                )}
              </div>
              <span
                className={`counter-state-pill ${activeSale.state}`}
                data-testid="counter-sale-state"
              >
                {saleStateLabel(activeSale.state)}
              </span>
            </div>

            {/* Connection & status banner: NEVER show "waiting" when connection is lost */}
            {activeSale.state === "waiting" && connectionStatus === "lost" && (
              <div className="counter-banner danger" role="alert" data-testid="counter-connection-lost">
                <strong>Connection lost</strong>
                <p>{connectionMessage || "Cannot reach Stellar Testnet Horizon. Payment checks are paused."}</p>
                <div className="counter-banner-actions">
                  <button type="button" className="create-draft-button" onClick={handleRetryConnection}>
                    Retry connection
                  </button>
                  <StatusLink />
                </div>
              </div>
            )}

            {activeSale.state === "waiting" && connectionStatus !== "lost" && (
              <div className="counter-banner waiting" role="status" data-testid="counter-waiting-banner">
                <strong>Waiting for payment…</strong>
                <p>Watching Stellar Testnet Horizon for an incoming {activeSale.amount} {activeCode} payment. One payment will never complete two sales.</p>
                <button type="button" className="refresh-button" onClick={() => watcherRef.current?.refresh()}>
                  Check now
                </button>
              </div>
            )}

            {activeSale.state === "possible_match" && activeSale.matchedPayment && (
              <div className="counter-banner warning" role="status" data-testid="counter-possible-match">
                <strong>Possible match found — not verified yet</strong>
                <p>
                  Observed incoming <strong><SensitiveAmount value={activeSale.matchedPayment.amount} unit={activeCode} /></strong> from{" "}
                  <code>{activeSale.matchedPayment.from}</code>. Check the Testnet ledger before completing the sale.
                </p>
                <p className="field-help">
                  Time <time dateTime={activeSale.matchedPayment.createdAt}>{formatLocalTime(activeSale.matchedPayment.createdAt)}</time> · Tx{" "}
                  <code>{activeSale.matchedPayment.transactionHash}</code>
                </p>
                <div className="counter-banner-actions">
                  <button
                    type="button"
                    className="create-draft-button"
                    disabled={verifyingSaleId === activeSale.id}
                    onClick={() => void handleVerifySale(activeSale)}
                  >
                    {verifyingSaleId === activeSale.id ? "Checking ledger…" : "Check ledger & verify"}
                  </button>
                  <button
                    type="button"
                    className="refresh-button"
                    disabled={verifyingSaleId === activeSale.id}
                    onClick={() => handleRejectMatch(activeSale.id)}
                  >
                    Not this payment
                  </button>
                </div>
              </div>
            )}

            {activeSale.state === "verified" && activeSale.verification && (
              <div className="counter-banner verified" role="status" data-testid="counter-verified-banner">
                <strong>Verified on Stellar Testnet</strong>
                <p>
                  Ledger #{activeSale.verification.ledger} · Closed{" "}
                  <time dateTime={activeSale.verification.ledgerClosedAt}>{formatLocalTime(activeSale.verification.ledgerClosedAt)}</time>
                </p>
                <p className="field-help">
                  Tx <code>{activeSale.verification.transactionHash}</code> ·{" "}
                  <Link href={`/app/inspect?hash=${encodeURIComponent(activeSale.verification.transactionHash)}`}>
                    Inspect transaction
                  </Link>
                </p>
                <div className="counter-banner-actions">
                  <button type="button" className="create-draft-button" onClick={handleNewSale}>
                    New sale
                  </button>
                </div>
              </div>
            )}

            {verifyFeedback && verifyFeedback.saleId === activeSale.id && verifyFeedback.tone === "error" && (
              <p className="field-error" role="alert">{verifyFeedback.message}</p>
            )}

            {/* Full-screen QR display */}
            {activeSale.state !== "verified" && (
              <div className="counter-qr-stage" data-testid="counter-qr-stage">
                {hideBalances ? (
                  <p role="status">QR code hidden by your privacy setting. Turn off balance hiding in Privacy settings to show the code.</p>
                ) : (
                  <>
                    <PaymentQr
                      value={activeQrUrl}
                      label={`Full-screen QR code for ${activeSale.amount} ${activeCode} Testnet sale`}
                    />
                    <p className="field-help counter-qr-caption">
                      Customer scans to pay <SensitiveAmount value={activeSale.amount} unit={activeCode} /> to{" "}
                      <code>{shortAddress(activeSale.destination)}</code>
                    </p>
                  </>
                )}
              </div>
            )}

            {activeSale.state !== "verified" && (
              <div className="counter-sale-footer-actions">
                <button
                  type="button"
                  className="refresh-button"
                  onClick={() => handleFinishUnverified(activeSale.id)}
                >
                  Finish unverified
                </button>
                <button
                  type="button"
                  className="refresh-button"
                  onClick={() => handleCancelSale(activeSale.id)}
                >
                  Cancel sale
                </button>
              </div>
            )}
          </section>
        </PanelBoundary>
      )}

      {/* Setup + Number Pad (shown when no sale is active) */}
      {!activeSale && (
        <PanelBoundary title="Counter setup and keypad">
          <section className="workspace-card counter-pad-card" aria-labelledby="counter-pad-title">
            {setup && !editingSetup ? (
              <div className="counter-setup-bar" data-testid="counter-setup-summary">
                <div>
                  <p className="card-kicker">RECEIVING SETUP</p>
                  <p className="counter-setup-line">
                    <strong>{counterAssetCode(setup.asset)}</strong> to <code>{shortAddress(setup.destination)}</code>
                  </p>
                </div>
                <button type="button" className="refresh-button" onClick={() => setEditingSetup(true)}>
                  Change setup
                </button>
              </div>
            ) : (
              <form className="draft-form counter-setup-form" noValidate onSubmit={handleSaveSetup}>
                <h2>Set up your counter once</h2>
                <p className="field-help">Recipient and asset are saved in this browser so each sale only needs an amount.</p>

                <label htmlFor="counter-recipient">Recipient public address</label>
                <input
                  id="counter-recipient"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="G… or M…"
                  value={destinationInput}
                  onChange={(event) => {
                    setDestinationInput(event.target.value);
                    setSetupError("");
                  }}
                />

                <fieldset className="request-asset-choice">
                  <legend>Asset</legend>
                  <label>
                    <input
                      type="radio"
                      name="counter-asset"
                      value="native"
                      checked={assetType === "native"}
                      onChange={() => {
                        setAssetType("native");
                        setSetupError("");
                      }}
                    />{" "}
                    XLM (native)
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="counter-asset"
                      value="issued"
                      checked={assetType === "issued"}
                      onChange={() => {
                        setAssetType("issued");
                        setSetupError("");
                      }}
                    />{" "}
                    Issued asset
                  </label>
                </fieldset>

                {assetType === "issued" && (
                  <>
                    <label htmlFor="counter-asset-code">Exact asset code</label>
                    <input
                      id="counter-asset-code"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={12}
                      placeholder="USDC"
                      value={assetCode}
                      onChange={(event) => {
                        setAssetCode(event.target.value);
                        setSetupError("");
                      }}
                    />
                    <label htmlFor="counter-asset-issuer">Full asset issuer address</label>
                    <input
                      id="counter-asset-issuer"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="G…"
                      value={assetIssuer}
                      onChange={(event) => {
                        setAssetIssuer(event.target.value);
                        setSetupError("");
                      }}
                    />
                  </>
                )}

                {setupError && <p className="field-error" role="alert">{setupError}</p>}
                <div className="counter-banner-actions">
                  <button type="submit" className="create-draft-button">Save counter setup</button>
                  {setup && (
                    <button type="button" className="refresh-button" onClick={() => setEditingSetup(false)}>
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            )}

            {setup && !editingSetup && (
              <div className="counter-keypad-section">
                <h2 id="counter-pad-title" className="sr-only">Enter sale amount</h2>
                <div className="counter-amount-display">
                  <label htmlFor="counter-amount-input" className="sr-only">
                    Sale amount in {counterAssetCode(setup.asset)}
                  </label>
                  <input
                    id="counter-amount-input"
                    data-testid="counter-amount-input"
                    className="counter-amount-input"
                    type={hideBalances ? "password" : "text"}
                    inputMode="decimal"
                    placeholder="0"
                    value={amountInput}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (/^\d{0,12}(?:\.\d{0,7})?$/.test(next)) {
                        setAmountInput(next);
                        setAmountError("");
                      }
                    }}
                  />
                  <span className="counter-amount-unit">{counterAssetCode(setup.asset)}</span>
                </div>

                {amountError && <p className="field-error" role="alert">{amountError}</p>}

                <div className="counter-keypad-grid" role="group" aria-label="Number pad">
                  {KEYPAD_KEYS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className="counter-key"
                      aria-label={key === "backspace" ? "Backspace" : key === "." ? "Decimal point" : key}
                      onClick={() => handleKeypadPress(key)}
                    >
                      {key === "backspace" ? "⌫" : key}
                    </button>
                  ))}
                </div>

                <div className="counter-pad-actions">
                  <button
                    type="button"
                    className="refresh-button counter-clear-button"
                    onClick={() => handleKeypadPress("clear")}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="create-draft-button counter-charge-button"
                    onClick={handleShowQr}
                  >
                    Show QR code
                  </button>
                </div>
              </div>
            )}
          </section>
        </PanelBoundary>
      )}

      {/* Daily summary */}
      <PanelBoundary title="Daily summary">
        <section
          className="workspace-card counter-summary-card"
          aria-labelledby="daily-summary-title"
          data-testid="counter-daily-summary"
        >
          <div className="card-heading">
            <div>
              <p className="card-kicker">TODAY · {todayKey}</p>
              <h2 id="daily-summary-title">Daily summary</h2>
            </div>
            <button
              type="button"
              className="refresh-button"
              onClick={handleExportCsv}
              disabled={dailySummary.totalSalesCount === 0}
            >
              Export CSV
            </button>
          </div>

          <p className="field-help">
            Verified, unverified and cancelled sales are kept apart. Browser-saved summaries are local records; inspect a transaction hash to re-check on Testnet Horizon.
          </p>

          <div className="counter-summary-grid">
            <article className="counter-summary-tile verified" data-testid="summary-bucket-verified">
              <h3>Verified ({dailySummary.verified.count})</h3>
              <BucketTotalList bucket={dailySummary.verified} />
            </article>
            <article className="counter-summary-tile unverified" data-testid="summary-bucket-unverified">
              <h3>Unverified ({dailySummary.unverified.count})</h3>
              <BucketTotalList bucket={dailySummary.unverified} />
            </article>
            <article className="counter-summary-tile cancelled" data-testid="summary-bucket-cancelled">
              <h3>Cancelled ({dailySummary.cancelled.count})</h3>
              <BucketTotalList bucket={dailySummary.cancelled} />
            </article>
          </div>

          {dailySummary.totalSalesCount === 0 ? (
            <p className="field-help">No sales recorded today yet.</p>
          ) : (
            <ol className="counter-sales-list" data-testid="counter-sales-list">
              {sales
                .filter((sale) => sale.dayKey === todayKey)
                .map((sale) => {
                  const code = counterAssetCode(sale.asset);
                  return (
                    <li
                      key={sale.id}
                      className="counter-sale-row"
                      data-testid="counter-sale-row"
                      data-state={sale.state}
                    >
                      <div className="counter-sale-row-top">
                        <div>
                          <strong>
                            <SensitiveAmount value={sale.amount} unit={code} />
                          </strong>
                          <span className="counter-sale-time">
                            {" "}· <time dateTime={sale.createdAt}>{formatLocalTime(sale.createdAt)}</time>
                          </span>
                        </div>
                        <span className={`counter-state-pill ${sale.state}`}>
                          {saleStateLabel(sale.state)}
                        </span>
                      </div>
                      {sale.matchedPayment && (
                        <p className="field-help">
                          Tx <code>{sale.matchedPayment.transactionHash}</code>{" "}
                          <Link href={`/app/inspect?hash=${encodeURIComponent(sale.matchedPayment.transactionHash)}`}>
                            Inspect
                          </Link>
                        </p>
                      )}
                      {sale.state === "unverified" && sale.matchedPayment && (
                        <div className="counter-row-actions">
                          <button
                            type="button"
                            className="refresh-button"
                            disabled={verifyingSaleId === sale.id}
                            onClick={() => void handleVerifySale(sale)}
                          >
                            {verifyingSaleId === sale.id ? "Checking ledger…" : "Check ledger & verify"}
                          </button>
                        </div>
                      )}
                      {verifyFeedback && verifyFeedback.saleId === sale.id && verifyFeedback.tone === "error" && (
                        <p className="field-error" role="alert">{verifyFeedback.message}</p>
                      )}
                    </li>
                  );
                })}
            </ol>
          )}
        </section>
      </PanelBoundary>
    </main>
  );
}
