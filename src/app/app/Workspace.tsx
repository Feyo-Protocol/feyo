"use client";
import { observationLabel, type ReadObservation } from "@/lib/stellar/read-provider";
import { FundAccount, GettingStarted, ReceiveAccount, type PaymentProgress } from "@/components/payment/Onboarding";
import { useStoredTools, StoredAttemptNotice } from "@/components/payment/StoredTools";
import { DeferredPanel } from "@/components/payment/DeferredPanel";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { WalletConnection } from "@/components/wallet/WalletConnection";
import { PaymentStatus } from "@/components/payment/PaymentStatus";
import { RecipientWarning, Recipients } from "@/components/payment/Recipients";
import { IncomingPayments } from "@/components/payment/IncomingPayments";




import { PaymentVerification } from "@/components/payment/PaymentVerification";
import { AssetDomainCheck } from "@/components/payment/AssetDomainCheck";
import { RecipientReadiness } from "@/components/payment/RecipientReadiness";
import { SessionDraftList } from "@/components/payment/SessionDraftList";
import { ExtendedPaymentPanel } from "@/components/payment/ExtendedPaymentPanel";
import { isContractDestination } from "@/lib/stellar/address";
import { parseFederationAddress, resolveFederationAddress, type FederationResolution } from "@/lib/stellar/federation";

import { FreighterAdapter } from "@/wallet/freighter-adapter";
import type { PaymentStatusData } from "@/components/payment/status-model";
import { addDraft, clearDrafts, draftScopeKey, draftsForScope, emptyDraftList, MAX_SESSION_DRAFTS, removeDraft, selectDraft, selectedDraft } from "@/lib/payments/drafts";
import { createPaymentIntent, createPaymentIntentId, type PaymentAsset, type PaymentValidationIssue } from "@/lib/payments/intent";
import { fetchTestnetAccountBalances, LatestBalanceRequest, type StellarAssetBalance, type StellarBalanceError } from "@/lib/stellar/account-balances";
import { parseStellarDestination } from "@/lib/stellar/address";
import { ScopulyAdapter } from "@/wallet/scopuly-adapter";
import type { WalletName, WalletState } from "@/wallet/types";
import type { IncomingPayment } from "@/lib/stellar/incoming-payments";
import type { TestnetPaymentVerificationFormInput } from "@/lib/stellar/payment-verification";
import { isIssuedRequestAsset, type TestnetPaymentRequest } from "@/lib/payments/request";

const loadPreview = () => import("@/components/payment/UnsignedPaymentPreview").then(m => m.UnsignedPaymentPreview);
const loadSmart = () => import("@/components/wallet/SmartWalletSetup").then(m => m.SmartWalletSetup);
const loadClaims = () => import("@/components/payment/ClaimableBalances").then(m => m.ClaimableBalances);
const loadPath = () => import("@/components/payment/PathPaymentPanel").then(m => m.PathPaymentPanel);
const loadAnchor = () => import("@/components/payment/TestAnchorPanel").then(m => m.TestAnchorPanel);
const loadStatement = () => import("@/components/payment/AccountStatement").then(m => m.AccountStatement);
const loadBackup = () => import("@/components/payment/BackupSettings").then(m => m.BackupSettings);
const loadTrustline = () => import("@/components/payment/TrustlinePanel").then(m => m.TrustlinePanel);

type BalanceState = { address: string; balances: StellarAssetBalance[]; omittedPoolShares: number; rpcLedger?: number; observation?: ReadObservation } | { address: string; error: StellarBalanceError } | null;

const NATIVE_KEY = "native:XLM";
const assetKeyOf = (asset: PaymentAsset) => asset.type === "native" ? NATIVE_KEY : `issued:${asset.code}:${asset.issuer}`;

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-5)}`;
}

export default function Workspace({ paymentRequest, agentProposed = false, receiveOnly = false }: { receiveOnly?: boolean; paymentRequest?: TestnetPaymentRequest; agentProposed?: boolean }) {
  const [provider, setProvider] = useState<WalletName>("Freighter");
  // A fresh subtree also invalidates pending reads when wallets share an address.
  return <WalletSession key={provider} provider={provider} select={setProvider} paymentRequest={paymentRequest} agentProposed={agentProposed} receiveOnly={receiveOnly} />;
}

function WalletSession({provider,select,paymentRequest,agentProposed,receiveOnly}:{
  provider: WalletName; select: (name:WalletName)=>void; paymentRequest?: TestnetPaymentRequest; agentProposed: boolean; receiveOnly: boolean;
}) {
  const [walletAdapter] = useState(() => provider === "Scopuly" ? new ScopulyAdapter() : new FreighterAdapter());
  const [wallet, setWallet] = useState<WalletState>({ status: "idle", account: null, error: null });
  const [balanceState, setBalanceState] = useState<BalanceState>(null);
  const [progress, setProgress] = useState<PaymentProgress>({ signed: false, submitted: false, verified: false });
  const onProgress = useCallback((value: PaymentProgress) => setProgress(value), []);
  const [refreshCount, setRefreshCount] = useState(0);
  const balanceRequest = useRef(new LatestBalanceRequest());
  const [recipient, setRecipient] = useState("");
  const recipientRef = useRef("");
  const [createAccount, setCreateAccount] = useState(false);
  const [federationLookup, setFederationLookup] = useState<{ input: string; result: FederationResolution } | null>(null);
  const [federationBusy, setFederationBusy] = useState(false);
  const federationControllerRef = useRef<AbortController | null>(null);
  const [amount, setAmount] = useState("");
  const [assetKey, setAssetKey] = useState(NATIVE_KEY);
  // Set only when the payer imports an issued-asset request; the asset is then rechecked on every wallet change.
  const [requestedAssetKey, setRequestedAssetKey] = useState<string | null>(null);
  const [issues, setIssues] = useState<PaymentValidationIssue[]>([]);
  // Session-only drafts (#24): memory only, bound to the wallet scope below.
  const [draftList, setDraftList] = useState(() => emptyDraftList(draftScopeKey({ status: "idle" })));
  const [draftFeedback, setDraftFeedback] = useState("");
  // Details copied from a listed incoming payment into Verify; the user still runs the check.
  const [verifyPrefill, setVerifyPrefill] = useState<{ id: number; form: TestnetPaymentVerificationFormInput } | null>(null);

  const activeAddress = wallet.status === "connected" ? wallet.account?.address : undefined;
  const storedTools = useStoredTools(activeAddress);
  const verificationContextKey = [
    wallet.status,
    wallet.account?.address ?? "no-account",
    wallet.account?.network.networkPassphrase ?? "no-network",
  ].join("|");
  const draftScope = String(draftScopeKey({ status: wallet.status, address: wallet.account?.address, networkPassphrase: wallet.account?.network.networkPassphrase }));
  const sessionDrafts = draftsForScope(draftList, draftScope);
  const draftIntent = selectedDraft(sessionDrafts);
  const draft: PaymentStatusData | null = draftIntent ? { state: "draft", source: "local", network: "testnet" } : null;

  // A federation answer is discarded on wallet/network changes, unmount, edits
  // and cancellation. Nothing is resolved while the user types.
  useEffect(() => {
    federationControllerRef.current?.abort();
    queueMicrotask(() => {
      setFederationLookup(null);
      setFederationBusy(false);
    });
  }, [verificationContextKey]);
  useEffect(() => () => { federationControllerRef.current?.abort(); }, []);

  function updateRecipient(value: string) {
    recipientRef.current = value;
    federationControllerRef.current?.abort();
    setFederationLookup(null);
    setFederationBusy(false);
    setRecipient(value);
  }

  async function resolveFederation() {
    const input = recipientRef.current.trim();
    if (!parseFederationAddress(input)) {
      setFederationLookup({ input, result: { kind: "invalid", message: "Enter a federation address in the form name*example.com." } });
      return;
    }
    federationControllerRef.current?.abort();
    const controller = new AbortController();
    federationControllerRef.current = controller;
    setFederationBusy(true);
    setFederationLookup(null);
    const result = await resolveFederationAddress(input, { signal: controller.signal });
    if (controller.signal.aborted || recipientRef.current.trim() !== input) return;
    setFederationLookup({ input, result });
    setFederationBusy(false);
  }

  useEffect(() => {
    const requestGuard = balanceRequest.current;
    if (!activeAddress) {
      requestGuard.invalidate();
      return;
    }
    const currentRequest = requestGuard.begin(activeAddress);
    const controller = new AbortController();
    void fetchTestnetAccountBalances(activeAddress, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || !requestGuard.isCurrent(currentRequest, activeAddress)) return;
      if (result.ok) setBalanceState({ address: activeAddress, balances: result.value.balances, omittedPoolShares: result.value.omittedPoolShares, rpcLedger: result.value.rpcLedger, observation: result.value.observation });
      else setBalanceState({ address: activeAddress, error: result.error });
    });
    return () => {
      controller.abort();
      requestGuard.invalidate();
    };
  }, [activeAddress, refreshCount]);

  const balances = balanceState && activeAddress && balanceState.address === activeAddress && "balances" in balanceState ? balanceState.balances : null;
  const balanceLoading = !!activeAddress && (!balanceState || balanceState.address !== activeAddress);

  const assets = useMemo(() => {
    const available: PaymentAsset[] = [{ type: "native", code: "XLM" }];
    for (const balance of balances ?? []) {
      if (balance.kind === "issued") available.push({ type: "issued", code: balance.code, issuer: balance.issuer });
    }
    return available;
  }, [balances]);

  const handleWalletState = useCallback((state: WalletState) => {
    if (state.status !== "connected" || state.account?.address !== balanceRequest.current.getCurrentAddress() || state.account?.network.networkPassphrase !== wallet.account?.network.networkPassphrase) {
      setBalanceState(null);
      setProgress({ signed: false, submitted: false, verified: false });
      balanceRequest.current.invalidate();
      // Never fall back to XLM for an imported issued-asset request.
      setAssetKey(requestedAssetKey ?? NATIVE_KEY);
    }
    // Disconnect, account or network change drops the previous scope's drafts from memory.
    const nextScope = draftScopeKey({ status: state.status, address: state.account?.address, networkPassphrase: state.account?.network.networkPassphrase });
    setDraftList((list) => (list.scopeKey === nextScope ? list : emptyDraftList(nextScope)));
    if (nextScope !== draftScope) {
      setDraftFeedback("");
      setCreateAccount(false);
    }
    setWallet(state);
  }, [wallet.account?.network.networkPassphrase, draftScope, requestedAssetKey]);

  const requestDestination = paymentRequest ? parseStellarDestination(paymentRequest.destination) : null;
  const requestAsset = paymentRequest && isIssuedRequestAsset(paymentRequest.asset) ? paymentRequest.asset : null;
  const requestAssetKey = requestAsset ? assetKeyOf({ type: "issued", ...requestAsset }) : null;
  const heldRequestAsset = !!requestAssetKey && assets.some((asset) => assetKeyOf(asset) === requestAssetKey);
  const sameCodeOtherIssuer = !!requestAsset && assets.some((asset) => asset.type === "issued" && asset.code === requestAsset.code && asset.issuer !== requestAsset.issuer);
  const requestAssetMessage = !requestAsset ? "" : !activeAddress
    ? "Connect a Testnet wallet to check whether it holds this exact asset."
    : balanceLoading ? "Checking whether the connected wallet holds this exact asset…"
    : heldRequestAsset ? `The connected wallet holds ${requestAsset.code} from this exact issuer.`
    : balances === null ? "Could not read this wallet's balances, so the requested asset cannot be selected."
    : sameCodeOtherIssuer ? `The connected wallet holds ${requestAsset.code} from a different issuer. That is a different asset and will not be used. This wallet needs a trustline to the requested issuer.`
    : `The connected wallet does not hold ${requestAsset.code} from this issuer. It needs a trustline to the requested issuer and a balance before it can pay.`;

  /** The selected asset, or null when the selection (such as a requested issued asset) is not held by this wallet. */
  function selectedAsset(): PaymentAsset | null {
    return assets.find((asset) => assetKeyOf(asset) === assetKey) ?? null;
  }

  function saveDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const asset = selectedAsset();
    if (!asset) {
      setIssues([{ field: "asset", code: "invalid_asset", message: "The selected asset is not held by the connected wallet. Choose an asset this wallet holds." }]);
      return;
    }
    if (createAccount && asset.type !== "native") {
      setIssues([{ field: "asset", code: "invalid_asset", message: "Creating a new account funds it with native XLM only. Issued assets to new accounts are out of scope." }]);
      return;
    }
    const result = createPaymentIntent({
      intentId: createPaymentIntentId(),
      idempotencyKey: globalThis.crypto.randomUUID(),
      destination: recipient,
      amount,
      asset,
      network: "testnet",
    });
    if (!result.ok) {
      // Invalid input never changes the drafts already in the list.
      setIssues(result.issues);
      return;
    }
    setIssues([]);
    const added = addDraft(sessionDrafts, draftScope, result.intent);
    setDraftList(added.list);
    if (!added.ok) {
      setDraftFeedback(added.reason === "limit_reached" ? `Draft not added: this session holds at most ${MAX_SESSION_DRAFTS} drafts. Clear one to add another.` : "Draft not added.");
      return;
    }
    const count = added.list.drafts.length;
    setDraftFeedback(`${result.intent.amount.value} ${result.intent.asset.code} draft created and selected. ${count} local draft${count === 1 ? "" : "s"} in this session.`);
  }

  function clearOneDraft(intentId: string) {
    const target = sessionDrafts.drafts.find((d) => d.intentId === intentId);
    const next = removeDraft(sessionDrafts, draftScope, intentId);
    setDraftList(next);
    if (target) setDraftFeedback(`${target.amount.value} ${target.asset.code} draft cleared. ${next.drafts.length} local draft${next.drafts.length === 1 ? "" : "s"} remaining.`);
  }

  function openInVerify(payment: IncomingPayment) {
    setVerifyPrefill((previous) => ({
      id: (previous?.id ?? 0) + 1,
      form: {
        transactionHash: payment.transactionHash,
        source: payment.from,
        destination: payment.to,
        amount: payment.amount,
        assetType: payment.asset.type,
        assetCode: payment.asset.type === "issued" ? payment.asset.code : "",
        issuer: payment.asset.type === "issued" ? payment.asset.issuer : "",
      },
    }));
    requestAnimationFrame(() => document.getElementById("verification-hash")?.focus());
  }

  function clearAllDrafts() {
    setDraftList(clearDrafts(draftScope));
    setDraftFeedback("All local drafts cleared.");
  }

  const fieldError = (field: string) => issues.find((issue) => issue.field === field)?.message;
  const currentAsset: PaymentAsset = selectedAsset() ?? (requestAsset && assetKey === requestAssetKey ? { type: "issued", ...requestAsset } : { type: "native", code: "XLM" });

  if (receiveOnly) return <main className="workspace"><WalletConnection onSelectWallet={select} adapter={walletAdapter} onStateChange={handleWalletState} /><ReceiveAccount key={verificationContextKey} account={activeAddress} balances={balances} /></main>;

  return (
    <main className="workspace-shell">
      <header className="workspace-nav" onClick={(event) => {
        if (!paymentRequest) return;
        const anchor = (event.target as HTMLElement).closest("a");
        const href = anchor?.getAttribute("href");
        if (href?.startsWith("#")) {
          event.preventDefault();
          document.getElementById(href.slice(1))?.scrollIntoView();
        }
      }}>
        <Link className="workspace-brand" href="/"><span>f</span> feyo</Link>
        <nav aria-label="Workspace navigation">
          <a href="#overview">Overview</a><a href="#balances">Balances</a><a href="#draft">New draft</a><a href="#verify">Verify</a>
          <Link href="/app/requests">Request payment</Link><Link href="/app/assets">Explore assets</Link><Link href="/app/batch">Batch payouts</Link><Link href="/app/inspect">Inspect XDR</Link><Link href="/docs/stellar">Docs</Link>
        </nav>
        <details className="workspace-mobile-menu"><summary aria-label="Open workspace navigation">Menu</summary><div><a href="#overview">Overview</a><a href="#balances">Balances</a><a href="#draft">New draft</a><a href="#verify">Verify</a><Link href="/app/requests">Request payment</Link><Link href="/app/assets">Explore assets</Link><Link href="/app/batch">Batch payouts</Link><Link href="/app/inspect">Inspect XDR</Link><Link href="/docs/stellar">Docs</Link></div></details>
        <span className="network-pill"><i /> Stellar Testnet</span>
      </header>

      <section className="workspace-heading" id="overview">
        <div><p className="workspace-eyebrow">Testnet workspace <span>•</span> Explicit submission</p><h1>Payments, prepared with care.</h1>
          <p>Read public balances, check a recipient, review an XLM payment, sign it in your wallet, then deliberately submit the saved envelope and verify its exact hash on Testnet.</p></div>
        <div className="workspace-heading-meta"><span className="meta-label">NETWORK</span><strong>Stellar Testnet</strong><small>Test assets have no monetary value</small></div>
      </section>

      <StoredAttemptNotice present={storedTools.any} />
      <GettingStarted key={verificationContextKey} connected={!!activeAddress} funded={balances !== null && balances.some(b => b.kind === "native")} drafted={!!draftIntent} progress={progress} />
      <Link href="/app/receive">Receive Testnet assets</Link>
      {paymentRequest && <section className="workspace-card request-panel" aria-labelledby="incoming-request-title">
        <p className="card-kicker">SHARED REQUEST · STELLAR TESTNET</p><h2 id="incoming-request-title">Review this payment request</h2>
        {agentProposed && <p role="alert">Proposed by an AI agent. This untrusted request has not been approved, signed or sent. Independently verify every detail before using it.</p>}
        <dl><dt>Recipient</dt><dd><code>{paymentRequest.destination}</code>{requestDestination?.muxedId !== undefined && <small>Muxed destination · base account <code>{requestDestination.baseAddress}</code> · recipient ID <code>{requestDestination.muxedId}</code></small>}</dd>{requestAsset ? <><dt>Requested amount</dt><dd>{paymentRequest.amount} {requestAsset.code} · Issued asset</dd><dt>Asset issuer</dt><dd><code>{requestAsset.issuer}</code></dd></> : <><dt>Requested amount</dt><dd>{paymentRequest.amount} XLM · Native asset</dd></>}</dl>
        <RecipientWarning address={paymentRequest.destination} />
        {requestAsset && <p className="request-asset-status" role="status">{requestAssetMessage}</p>}
        {requestAsset && <p>The same code from another issuer is a different asset. Compare the full issuer with the sender; Feyo does not say whether an issuer is trustworthy.</p>}
        <p>Confirm this address with the sender. This link does not prove merchant identity or payment. It is reusable; check your earlier payments before paying again.</p>
        <button type="button" className="refresh-button" onClick={() => { updateRecipient(paymentRequest.destination); setAmount(paymentRequest.amount); setAssetKey(requestAssetKey ?? NATIVE_KEY); setRequestedAssetKey(requestAssetKey); setIssues([]); document.getElementById("recipient")?.focus(); }}>Use request details</button>
        <p>Next, create a local draft below. Check the details again before wallet approval. Editing the form creates a payment with your edited details; Feyo does not track invoice completion.</p>
      </section>}
      <DeferredPanel key="anchor-tool" resetKey={verificationContextKey} title="test anchor" load={loadAnchor} panelProps={{ adapter: walletAdapter, account: activeAddress }} />
      <div className="workspace-grid">
        <section className="workspace-card wallet-panel" aria-labelledby="wallet-title">
          <div className="card-heading"><div><p className="card-kicker">01 / ACCOUNT</p><h2 id="wallet-title">Connect your wallet</h2></div><span className={`connection-indicator ${wallet.status}`}>{wallet.status === "connected" ? "Connected" : wallet.status === "error" && wallet.error?.code === "unsupported_network" ? "Wrong network" : wallet.status === "error" ? "Connection issue" : wallet.status === "connecting" ? "Connecting" : "Disconnected"}</span></div>
          <WalletConnection onSelectWallet={select} adapter={walletAdapter} onStateChange={handleWalletState} />
          {wallet.status === "connected" && wallet.account && <p className="connected-account"><span>ACTIVE ACCOUNT</span><code title={wallet.account.address}>{shortAddress(wallet.account.address)}</code></p>}
        </section>

        <section className="workspace-card balances-panel" id="balances" aria-labelledby="balances-title">
          <div className="card-heading"><div><p className="card-kicker">02 / PORTFOLIO</p><h2 id="balances-title">Testnet balances</h2></div><button className="refresh-button" type="button" disabled={!activeAddress || balanceLoading} onClick={() => { setBalanceState(null); setRefreshCount((n) => n + 1); }}>{balanceLoading ? "Loading…" : "↻ Refresh"}</button></div>
          {!activeAddress ? <div className="balance-empty"><span className="empty-icon">↗</span><strong>Connect a Testnet account</strong><p>Your public XLM and issued asset balances will appear here.</p></div> : balanceLoading ? <div className="balance-loading" role="status"><span className="loading-dot" /> Reading public account data from Testnet Horizon…</div> : balanceState && "error" in balanceState ? <div className={`balance-message ${balanceState.error.code === "unfunded_account" ? "informational" : "error"}`} role={balanceState.error.code === "unfunded_account" ? "status" : "alert"}><strong>{balanceState.error.code === "unfunded_account" ? "Account not funded" : balanceState.error.code === "network_error" || balanceState.error.code === "endpoint_unavailable" ? "Horizon unavailable" : "Could not read balances"}</strong><p>{balanceState.error.message}</p>{balanceState.error.code === "unfunded_account" && <FundAccount key={activeAddress} account={activeAddress} refresh={() => { setBalanceState(null); setRefreshCount(n => n + 1); }} />}<button type="button" onClick={() => { setBalanceState(null); setRefreshCount((n) => n + 1); }}>Try again</button></div> : balanceState && balanceState.balances.length === 0 ? <div className="balance-message informational" role="status"><strong>No balances reported</strong><p>Horizon returned an empty balance list for this funded account.</p></div> : balanceState && <div className="balance-list">{balanceState.balances.map((balance) => <article className="balance-row" key={balance.kind === "native" ? "native" : `${balance.code}:${balance.issuer}`}><span className="asset-symbol">{balance.kind === "native" ? "✳" : balance.code.slice(0, 2)}</span><span className="balance-asset"><strong>{balance.code}</strong><small>{balance.kind === "native" ? "Native asset" : <><span>Issued asset · issuer </span><code title={balance.issuer}>{shortAddress(balance.issuer)}</code></>}</small></span><strong className="balance-amount">{balance.balance}<small>{balance.code}</small></strong></article>)}</div>}
          {balanceState && "balances" in balanceState && balanceState.omittedPoolShares > 0 && (
            <p className="data-source-note">{balanceState.omittedPoolShares} liquidity pool {balanceState.omittedPoolShares === 1 ? "position" : "positions"} not shown.</p>
          )}
          <p className="data-source-note">{balanceState ? ("balances" in balanceState ? (balanceState.observation ? observationLabel(balanceState.observation) + (balanceState.rpcLedger ? " · native balance only (issued assets unavailable)" : "") : "Provider not reported") : (balanceState.error.observation ? observationLabel(balanceState.error.observation) : "No successful provider observation")) : "Public Testnet data only"}</p>
        </section>

        <DeferredPanel key={`smart-wallet|${verificationContextKey}`} title="passkey smart wallet" autoOpen={storedTools.smart} load={loadSmart} panelProps={{ payer: activeAddress, adapter: walletAdapter }} />
        <DeferredPanel key={`claims|${verificationContextKey}`} title="claimable balances" autoOpen={storedTools.claim} load={loadClaims} panelProps={{ address: activeAddress, walletAdapter }} />
        {activeAddress && <DeferredPanel key={`statement|${verificationContextKey}`} title="account statement" load={loadStatement} panelProps={{ account: activeAddress }} />}

        <section className="workspace-card draft-panel" id="draft" aria-labelledby="draft-title">
          <div className="card-heading"><div><p className="card-kicker">03 / PAYMENT INTENT</p><h2 id="draft-title">Prepare a payment draft</h2></div><span className="draft-tag">LOCAL ONLY</span></div>
          <p className="form-intro">This validates details and creates a local draft. It cannot authorize or send funds.</p>
          <form className="draft-form" onSubmit={saveDraft} noValidate>
            <label htmlFor="recipient">Recipient G-address, muxed M-address or federation address</label>
            <div className="federation-resolve">
              <input id="recipient" name="recipient" autoComplete="off" spellCheck={false} placeholder="G… or name*example.com" value={recipient} aria-invalid={!!fieldError("destination")} aria-describedby={fieldError("destination") ? "recipient-error" : "recipient-help"} onChange={(e) => updateRecipient(e.target.value)} />
              <button type="button" className="refresh-button" data-testid="resolve-federation" disabled={federationBusy || !parseFederationAddress(recipient)} onClick={() => void resolveFederation()}>{federationBusy ? "Resolving…" : "Resolve federation address"}</button>
            </div>
            {fieldError("destination") ? <span className="field-error" id="recipient-error">{fieldError("destination")}</span> : <span className="field-help" id="recipient-help">Stellar G-address or muxed M-address; muxed IDs identify a recipient within the base account. A name like alice*example.com is resolved only when you press the button. Testnet C-addresses use the contract payment panel below.</span>}
            {federationLookup && (
              <div className={`federation-result ${federationLookup.result.kind}`} data-testid="federation-result" role={federationLookup.result.kind === "resolved" ? "group" : "alert"}>
                {federationLookup.result.kind === "resolved" ? (
                  <>
                    <p><code>{federationLookup.input}</code> resolved to <code data-testid="federation-resolved-address">{federationLookup.result.address}</code>.</p>
                    <p>The domain owner controls this answer. Check the full G-address with the recipient before you use it. Nothing has been added to a draft yet.</p>
                    <button type="button" className="refresh-button" data-testid="accept-federation" onClick={() => updateRecipient(federationLookup.result.kind === "resolved" ? federationLookup.result.address : recipient)}>Use this exact account</button>
                  </>
                ) : (
                  <p>{federationLookup.result.message}</p>
                )}
              </div>
            )}
            <Recipients address={recipient} choose={updateRecipient} />
            <label className="create-account-option">
              <input type="checkbox" data-testid="create-account-option" checked={createAccount} onChange={(event) => setCreateAccount(event.target.checked)} />
              Create a new account instead of paying an existing one
            </label>
            {createAccount && <p className="field-help">The amount below becomes the new account&apos;s starting balance and must be at least two base reserves read from the latest Testnet ledger. A mistyped but valid address would receive XLM nobody can recover. Muxed addresses are not supported here.</p>}
            <div className="form-row"><div><label htmlFor="asset">Asset</label><select id="asset" value={assetKey} onChange={(e) => setAssetKey(e.target.value)}>{assets.map((asset) => { const key = assetKeyOf(asset); return <option key={key} value={key}>{asset.type === "native" ? "XLM · Native" : `${asset.code} · ${shortAddress(asset.issuer)}`}</option>; })}{requestAsset && requestAssetKey === assetKey && !heldRequestAsset && <option value={requestAssetKey} disabled>{`${requestAsset.code} · ${shortAddress(requestAsset.issuer)} · not in this wallet`}</option>}</select>{currentAsset.type === "issued" && <span className="field-help issuer-full">Issuer: <code>{currentAsset.issuer}</code></span>}{currentAsset.type === "issued" && <AssetDomainCheck key={`${verificationContextKey}|${assetKey}`} code={currentAsset.code} issuer={currentAsset.issuer} />}</div><div><label htmlFor="amount">Exact amount</label><div className="amount-input"><input id="amount" name="amount" inputMode="decimal" placeholder="0.00" value={amount} aria-invalid={!!fieldError("amount")} aria-describedby={fieldError("amount") ? "amount-error" : "amount-help"} onChange={(e) => setAmount(e.target.value)} /><span>{currentAsset.code}</span></div>{fieldError("amount") ? <span className="field-error" id="amount-error">{fieldError("amount")}</span> : <span className="field-help" id="amount-help">Up to 7 decimal places</span>}</div></div>
            {fieldError("asset") && <p className="field-error" role="alert">{fieldError("asset")}</p>}
            {isContractDestination(recipient) ? <p>Contract recipient · SAC simulation checks readiness.</p> : <RecipientReadiness
              key={`${verificationContextKey}|${recipient}|${assetKey}`}
              destination={recipient}
              asset={currentAsset}
              contextKey={verificationContextKey}
            />}
            <div className="testnet-lock"><span>◎</span><div><strong>Stellar Testnet</strong><small>Network is fixed for this workspace.</small></div><span className="lock-label">LOCKED</span></div>
            <button className="create-draft-button" type="submit">Create local draft <span>→</span></button>
          </form>
          <SessionDraftList
            drafts={sessionDrafts.drafts}
            selectedId={sessionDrafts.selectedId}
            onSelect={(intentId) => setDraftList(selectDraft(sessionDrafts, draftScope, intentId))}
            onClear={clearOneDraft}
            onClearAll={clearAllDrafts}
            feedback={draftFeedback}
          />
          {(!draftIntent || !isContractDestination(draftIntent.destination)) && (draftIntent || activeAddress) && (
            <DeferredPanel key={`${verificationContextKey}|${draftIntent?.intentId ?? "no-draft"}|${createAccount ? "create" : "pay"}`} title="classic payment controls" autoOpen load={loadPreview} panelProps={{ onProgress, walletAdapter, source: activeAddress, intent: draftIntent, operationType: createAccount ? "create_account" : "payment" }} />
          )}
        </section>

        <DeferredPanel key={`trustline|${verificationContextKey}`} title="trustlines" autoOpen load={loadTrustline} panelProps={{ walletAdapter, source: activeAddress }} />
        <ExtendedPaymentPanel key={`extended|${verificationContextKey}|${draftIntent?.intentId ?? "none"}`} wallet={walletAdapter} account={activeAddress} draft={draftIntent} />
        <DeferredPanel key={`path|${verificationContextKey}`} title="path payments" autoOpen={storedTools.path} load={loadPath} panelProps={{ walletAdapter, source: activeAddress, balances }} />
        <section className="workspace-status" aria-label="Draft lifecycle"><div className="status-intro"><p className="card-kicker">04 / LIFECYCLE</p><h2>Intent status</h2><p>This panel shows local draft status. A submitted payment is checked against its exact Testnet hash above.</p></div><PaymentStatus payment={draft} /></section>
        {activeAddress && <IncomingPayments key={`incoming|${verificationContextKey}`} account={activeAddress} onVerify={openInVerify} />}
        <PaymentVerification key={`${verificationContextKey}|${verifyPrefill?.id ?? 0}`} initialForm={verifyPrefill?.form} />
        <DeferredPanel title="encrypted backup" load={loadBackup} panelProps={{}} />
      </div>
      <footer className="workspace-footer"><span>FEYO · OPEN SOURCE STELLAR FINTECH</span><span>Testnet only · Explicit signing and submission</span><Link href="/docs/roadmap">Product roadmap ↗</Link></footer>
    </main>
  );
}
