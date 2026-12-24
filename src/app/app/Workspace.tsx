"use client";
import { validationKey } from "@/lib/i18n/messages";
import { useLocale } from "@/components/LocaleProvider";
import { observationLabel, type ReadObservation } from "@/lib/stellar/read-provider";
import { FundAccount, GettingStarted, ReceiveAccount, type PaymentProgress } from "@/components/payment/Onboarding";
import { useStoredTools, StoredAttemptNotice } from "@/components/payment/StoredTools";
import { PanelBoundary } from "@/components/reliability/PanelBoundary";
import { StatusLink } from "@/components/reliability/StatusLink";
import { TestnetResetNotice } from "@/components/reliability/TestnetResetNotice";
import { DeferredPanel } from "@/components/payment/DeferredPanel";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { WalletConnection } from "@/components/wallet/WalletConnection";
import { PaymentStatus } from "@/components/payment/PaymentStatus";
import { RecipientWarning, Recipients } from "@/components/payment/Recipients";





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
import { formatRequestTimeLeft, isIssuedRequestAsset, isRequestExpired, type TestnetPaymentRequest } from "@/lib/payments/request";
import { parseSharedRecipientFragment } from "@/lib/payments/share";
import { SecurityCheckup } from "@/components/security/SecurityCheckup";
import { ContractTokenPanel } from "@/components/tokens/ContractTokenPanel";
import { PaymentTemplatesPanel } from "@/components/payment/PaymentTemplatesPanel";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";

const loadPreview = () => import("@/components/payment/UnsignedPaymentPreview").then(m => m.UnsignedPaymentPreview);
const loadSmart = () => import("@/components/wallet/SmartWalletSetup").then(m => m.SmartWalletSetup);
const loadClaims = () => import("@/components/payment/ClaimableBalances").then(m => m.ClaimableBalances);
const loadRefundable = () => import("@/components/payment/RefundablePayments").then(m => m.RefundablePayments);
const loadPath = () => import("@/components/payment/PathPaymentPanel").then(m => m.PathPaymentPanel);
const loadAnchor = () => import("@/components/payment/TestAnchorPanel").then(m => m.TestAnchorPanel);
const loadStatement = () => import("@/components/payment/AccountStatement").then(m => m.AccountStatement);
// Shown only with a connected account, so it is not part of the first page load.
const loadIncoming = () => import("@/components/payment/IncomingPayments").then(m => m.IncomingPayments);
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
  const { t } = useLocale();
  const { hideBalances } = usePrivacySettings();
  const [walletAdapter] = useState(() => provider === "Scopuly" ? new ScopulyAdapter() : new FreighterAdapter());
  const [wallet, setWallet] = useState<WalletState>({ status: "idle", account: null, error: null });
  const [balanceState, setBalanceState] = useState<BalanceState>(null);
  const [progress, setProgress] = useState<PaymentProgress>({ signed: false, submitted: false, verified: false });
  const onProgress = useCallback((value: PaymentProgress) => setProgress(value), []);
  const [refreshCount, setRefreshCount] = useState(0);
  const balanceRequest = useRef(new LatestBalanceRequest());
  const [recipient, setRecipient] = useState("");
  const recipientRef = useRef("");
  const [sharedRecipientNotice, setSharedRecipientNotice] = useState("");
  const [createAccount, setCreateAccount] = useState(false);
  const [federationLookup, setFederationLookup] = useState<{ input: string; result: FederationResolution } | null>(null);
  const [federationBusy, setFederationBusy] = useState(false);
  const federationControllerRef = useRef<AbortController | null>(null);
  const [amount, setAmount] = useState("");
  const [memoType, setMemoType] = useState<"none" | "text" | "id">("none");
  const [memoValue, setMemoValue] = useState("");
  const [assetKey, setAssetKey] = useState(NATIVE_KEY);
  // Set only when the payer imports an issued-asset request; the asset is then rechecked on every wallet change.
  const [requestedAssetKey, setRequestedAssetKey] = useState<string | null>(null);
  const [issues, setIssues] = useState<PaymentValidationIssue[]>([]);
  // Session-only drafts (#24): memory only, bound to the wallet scope below.
  const [draftList, setDraftList] = useState(() => emptyDraftList(draftScopeKey({ status: "idle" })));
  const [draftFeedback, setDraftFeedback] = useState("");
  const [requestNowMs, setRequestNowMs] = useState(() => Date.now());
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

  useEffect(() => {
    if (paymentRequest || receiveOnly) return;
    const shared = parseSharedRecipientFragment(window.location.hash);
    if (!shared) return;
    queueMicrotask(() => {
      recipientRef.current = shared.address;
      setRecipient(shared.address);
      setSharedRecipientNotice("Shared recipient address loaded for review. Check the full address and enter the amount yourself.");
    });
  }, [paymentRequest, receiveOnly]);
  useEffect(() => {
    if (receiveOnly || typeof IntersectionObserver === "undefined") return;
    const links = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Workspace navigation"] a[href^="#"]')];
    const targets = links.map((link) => document.getElementById(link.hash.slice(1))).filter((el): el is HTMLElement => !!el);
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (!visible) return;
      for (const link of links) link.classList.toggle("is-active", link.hash === `#${visible.target.id}`);
    }, { rootMargin: "-20% 0px -60% 0px" });
    targets.forEach((target) => observer.observe(target));
    return () => observer.disconnect();
  }, [receiveOnly]);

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

  useEffect(() => {
    if (!paymentRequest?.expiresAt) return;
    const sync = () => setRequestNowMs(Date.now());
    const info = formatRequestTimeLeft(paymentRequest.expiresAt, Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!info.expired && info.nextTickMs !== null) {
      timer = setTimeout(sync, info.nextTickMs);
    }
    const onVisible = () => { if (!document.hidden) sync(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", sync);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", sync);
    };
  }, [paymentRequest?.expiresAt, requestNowMs]);

  const requestDestination = paymentRequest ? parseStellarDestination(paymentRequest.destination) : null;
  const requestTimeLeft = paymentRequest?.expiresAt ? formatRequestTimeLeft(paymentRequest.expiresAt, requestNowMs) : null;
  const requestExpired = paymentRequest ? isRequestExpired(paymentRequest, requestNowMs) : false;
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
      ...(memoType === "text" ? { memo: { type: "text" as const, value: memoValue } } : memoType === "id" ? { memo: { type: "id" as const, value: memoValue } } : {}),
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
    setDraftFeedback(hideBalances ? `Local draft created and selected. ${count} local draft${count === 1 ? "" : "s"} in this session.` : `${result.intent.amount.value} ${result.intent.asset.code} draft created and selected. ${count} local draft${count === 1 ? "" : "s"} in this session.`);
  }

  function clearOneDraft(intentId: string) {
    const target = sessionDrafts.drafts.find((d) => d.intentId === intentId);
    const next = removeDraft(sessionDrafts, draftScope, intentId);
    setDraftList(next);
    if (target) setDraftFeedback(hideBalances ? `Local draft cleared. ${next.drafts.length} local draft${next.drafts.length === 1 ? "" : "s"} remaining.` : `${target.amount.value} ${target.asset.code} draft cleared. ${next.drafts.length} local draft${next.drafts.length === 1 ? "" : "s"} remaining.`);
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

  const fieldError = (field: string) => { const issue = issues.find(item => item.field === field); const key = issue && validationKey(issue.message); return key ? t(key) : issue?.message; };
  const currentAsset: PaymentAsset = selectedAsset() ?? (requestAsset && assetKey === requestAssetKey ? { type: "issued", ...requestAsset } : { type: "native", code: "XLM" });

  if (receiveOnly) return <main className="workspace workspace-receive"><header className="workspace-heading"><div><p className="workspace-eyebrow"><i className="workspace-dot" aria-hidden="true" />Stellar Testnet <span>·</span> Test assets have no monetary value</p><h1>Receive on Stellar Testnet</h1><p>Connect your wallet to show your receiving address and QR code, then share them with whoever is paying you.</p></div></header><div className="workspace-grid"><PanelBoundary title="Wallet connection"><WalletConnection onSelectWallet={select} adapter={walletAdapter} onStateChange={handleWalletState} /></PanelBoundary><PanelBoundary title="Receive assets"><ReceiveAccount key={verificationContextKey} account={activeAddress} balances={balances} /></PanelBoundary></div></main>;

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
        <nav aria-label="Workspace navigation">
          <p className="workspace-nav-label">On this page</p>
          <a href="#overview">Overview</a><a href="#balances">Balances</a><a href="#draft">New draft</a><a href="#verify">Verify</a><a href="#more-tools">More tools</a>
          <p className="workspace-nav-label">Tools</p>
          <Link href="/app/batch">Batch payouts</Link><Link href="/app/inspect">Inspect XDR</Link><Link className="workspace-nav-extra" href="/app/requests">Payment requests</Link><Link className="workspace-nav-extra" href="/app/invoice">Invoices</Link><Link className="workspace-nav-extra" href="/app/receive">Receive</Link><Link className="workspace-nav-extra" href="/app/activity">Activity</Link>
          <p className="workspace-nav-label workspace-nav-extra">Testnet only</p><p className="workspace-nav-note">Test assets have no monetary value. You sign every payment in your own wallet.</p>
        </nav>
        <details className="workspace-mobile-menu"><summary aria-label="Open workspace navigation">Menu</summary><div><a href="#overview">Overview</a><a href="#balances">Balances</a><a href="#draft">New draft</a><a href="#verify">Verify</a><a href="#more-tools">More tools</a><Link href="/app/batch">Batch payouts</Link><Link href="/app/inspect">Inspect XDR</Link></div></details>
      </header>

      <section className="workspace-heading" id="overview">
        <div><p className="workspace-eyebrow"><i className="workspace-dot" aria-hidden="true" />Stellar Testnet <span>·</span> Test assets have no monetary value</p><h1>{t("workspace")}</h1>
          <p>Connect a Testnet wallet, prepare a payment, sign it in your wallet, then submit it yourself and check the result on the ledger. Nothing moves without your click.</p></div>
      </section>

      <TestnetResetNotice check={!!activeAddress} />
      <StoredAttemptNotice present={storedTools.any} />
      <PanelBoundary title="Getting started"><GettingStarted key={verificationContextKey} connected={!!activeAddress} funded={balances !== null && balances.some(b => b.kind === "native")} drafted={!!draftIntent} progress={progress} /></PanelBoundary>
      <Link className="workspace-quick-link" href="/app/receive">Receive Testnet assets <span aria-hidden="true">→</span></Link>
      {paymentRequest && <section className="workspace-card request-panel" aria-labelledby="incoming-request-title">
        <p className="card-kicker">Shared request</p><h2 id="incoming-request-title">Review this payment request</h2>
        {agentProposed && <p role="alert">Proposed by an AI agent. This untrusted request has not been approved, signed or sent. Independently verify every detail before using it.</p>}
        <dl><dt>Recipient</dt><dd><code>{paymentRequest.destination}</code>{requestDestination?.muxedId !== undefined && <small>Muxed destination · base account <code>{requestDestination.baseAddress}</code> · recipient ID <code>{requestDestination.muxedId}</code></small>}</dd>{requestAsset ? <><dt>Requested amount</dt><dd>{paymentRequest.amount} {requestAsset.code} · Issued asset</dd><dt>Asset issuer</dt><dd><code>{requestAsset.issuer}</code></dd></> : <><dt>Requested amount</dt><dd>{paymentRequest.amount} XLM · Native asset</dd></>}{paymentRequest.expiresAt && <><dt>Expires (UTC)</dt><dd><time dateTime={paymentRequest.expiresAt}>{paymentRequest.expiresAt}</time>{requestTimeLeft && <span className={requestExpired ? "request-expiry-badge expired" : "request-expiry-badge"} data-testid="request-time-left">{requestExpired ? " · Expired" : ` · ${requestTimeLeft.label}`}</span>}</dd></>}</dl>
        {requestExpired && <p className="request-expiry-alert" role="alert">This payment request has expired and cannot fill in the payment form. Ask the sender for a new request link.</p>}
        {!requestExpired && paymentRequest.expiresAt && <p className="field-help">Time left is based on your device clock. Anyone can edit a link, so expiry is a reminder for honest payers, not protection.</p>}
        <RecipientWarning address={paymentRequest.destination} />
        {requestAsset && <p className="request-asset-status" role="status">{requestAssetMessage}</p>}
        {requestAsset && <p>The same code from another issuer is a different asset. Compare the full issuer with the sender; Feyo does not say whether an issuer is trustworthy.</p>}
        <p>Confirm this address with the sender. This link does not prove merchant identity or payment. It is reusable; check your earlier payments before paying again.</p>
        <button type="button" className="refresh-button" disabled={requestExpired} onClick={() => { if (isRequestExpired(paymentRequest)) { setRequestNowMs(Date.now()); return; } updateRecipient(paymentRequest.destination); setAmount(paymentRequest.amount); setAssetKey(requestAssetKey ?? NATIVE_KEY); setRequestedAssetKey(requestAssetKey); setIssues([]); document.getElementById("recipient")?.focus(); }}>Use request details</button>
        <p>Next, create a local draft below. Check the details again before wallet approval. Editing the form creates a payment with your edited details; Feyo does not track invoice completion.</p>
      </section>}
            <section className="workspace-section" id="account" aria-labelledby="account-title">
        <div className="workspace-section-heading"><h2 id="account-title">Your account</h2><p>Connect a Testnet wallet, see what it holds and check its settings.</p></div>
        <div className="workspace-grid">
        <PanelBoundary title="Wallet connection"><section className="workspace-card wallet-panel" aria-labelledby="wallet-title">
          <div className="card-heading"><div><p className="card-kicker">Account</p><h2 id="wallet-title">{t("wallet")}</h2></div><span className={`connection-indicator ${wallet.status}`}>{wallet.status === "connected" ? t("connected") : wallet.status === "error" && wallet.error?.code === "unsupported_network" ? t("wrongNetwork") : wallet.status === "error" ? t("connectionIssue") : wallet.status === "connecting" ? t("connecting") : t("disconnected")}</span></div>
          <WalletConnection onSelectWallet={select} adapter={walletAdapter} onStateChange={handleWalletState} />
          {wallet.status === "connected" && wallet.account && <p className="connected-account"><span>Active account</span><code title={wallet.account.address}>{shortAddress(wallet.account.address)}</code></p>}
        </section></PanelBoundary>

        <PanelBoundary title="Testnet balances"><section className="workspace-card balances-panel" id="balances" aria-labelledby="balances-title">
          <div className="card-heading"><div><p className="card-kicker">Portfolio</p><h2 id="balances-title">{t("balances")}</h2></div><button className="refresh-button" type="button" disabled={!activeAddress || balanceLoading} onClick={() => { setBalanceState(null); setRefreshCount((n) => n + 1); }}>{balanceLoading ? t("loading") : t("refresh")}</button></div>
          {!activeAddress ? <div className="balance-empty"><span className="empty-icon">↗</span><strong>{t("connectAccount")}</strong><p>{t("publicBalances")}</p></div> : balanceLoading ? <div className="balance-loading" role="status"><span className="loading-dot" /> Reading public account data from Testnet Horizon…</div> : balanceState && "error" in balanceState ? <div className={`balance-message ${balanceState.error.code === "unfunded_account" ? "informational" : "error"}`} role={balanceState.error.code === "unfunded_account" ? "status" : "alert"}><strong>{balanceState.error.code === "unfunded_account" ? "Account not funded" : balanceState.error.code === "network_error" || balanceState.error.code === "endpoint_unavailable" ? "Horizon unavailable" : "Could not read balances"}</strong><p>{balanceState.error.message}</p>{balanceState.error.code !== "unfunded_account" && balanceState.error.code !== "invalid_address" && <StatusLink />}{balanceState.error.code === "unfunded_account" && <FundAccount key={activeAddress} account={activeAddress} refresh={() => { setBalanceState(null); setRefreshCount(n => n + 1); }} />}<button type="button" onClick={() => { setBalanceState(null); setRefreshCount((n) => n + 1); }}>Try again</button></div> : balanceState && balanceState.balances.length === 0 ? <div className="balance-message informational" role="status"><strong>No balances reported</strong><p>Horizon returned an empty balance list for this funded account.</p></div> : balanceState && <div className="balance-list">{balanceState.balances.map((balance) => <article className="balance-row" key={balance.kind === "native" ? "native" : `${balance.code}:${balance.issuer}`}><span className="asset-symbol">{balance.kind === "native" ? "✳" : balance.code.slice(0, 2)}</span><span className="balance-asset"><strong>{balance.code}</strong><small>{balance.kind === "native" ? "Native asset" : <><span>Issued asset · issuer </span><code title={balance.issuer}>{shortAddress(balance.issuer)}</code></>}</small></span><strong className="balance-amount"><SensitiveAmount value={balance.balance} unit={balance.code} /></strong>{balance.kind === "native" && balance.spendable !== undefined && <dl className="balance-reserve-details"><div><dt>Total XLM</dt><dd><SensitiveAmount value={balance.balance} unit="XLM" /></dd></div><div><dt>Minimum reserve</dt><dd><SensitiveAmount value={balance.minimumReserve ?? "Unavailable"} unit="XLM" /></dd></div><div><dt>Committed to offers</dt><dd><SensitiveAmount value={balance.sellingLiabilities ?? "Unavailable"} unit="XLM" /></dd></div><div><dt>Spendable XLM</dt><dd><strong><SensitiveAmount value={balance.spendable ?? "Unavailable"} unit="XLM" /></strong></dd></div></dl>}</article>)}</div>}
          {balanceState && "balances" in balanceState && balanceState.omittedPoolShares > 0 && (
            <p className="data-source-note">{balanceState.omittedPoolShares} liquidity pool {balanceState.omittedPoolShares === 1 ? "position" : "positions"} not shown.</p>
          )}
          <p className="data-source-note">{balanceState ? ("balances" in balanceState ? (balanceState.observation ? observationLabel(balanceState.observation) + (balanceState.rpcLedger ? " · native balance only (issued assets unavailable)" : "") : "Provider not reported") : (balanceState.error.observation ? observationLabel(balanceState.error.observation) : "No successful provider observation")) : t("publicOnly")}</p>
          <p className="data-source-note"><Link href="/app/assets#my-offers">View my open offers</Link> · <Link href="/app/assets#order-book">Explore XLM order books</Link></p>
        </section></PanelBoundary>

        <SecurityCheckup key={`checkup|${verificationContextKey}`} account={activeAddress} />
        <ContractTokenPanel key={`tokens|${verificationContextKey}`} account={activeAddress} />

        </div>
      </section>
      <section className="workspace-section" id="send" aria-labelledby="send-title">
        <div className="workspace-section-heading"><h2 id="send-title">Send a payment</h2><p>Prepare a draft, review it, sign it in your wallet and submit it yourself.</p></div>
        <div className="workspace-grid">
        <PanelBoundary title="Payment draft"><section className="workspace-card draft-panel" id="draft" aria-labelledby="draft-title">
          <div className="card-heading"><div><p className="card-kicker">New payment</p><h2 id="draft-title">{t("draft")}</h2></div><span className="draft-tag">{t("localOnly")}</span></div>
          <p className="form-intro">{t("draftIntro")}</p>
          {sharedRecipientNotice && <p className="field-help" role="status" data-testid="shared-recipient-notice">{sharedRecipientNotice}</p>}
          <form className="draft-form" onSubmit={saveDraft} noValidate>
            <label htmlFor="recipient">{t("recipient")}</label>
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
            <div className="form-row"><div><label htmlFor="asset">{t("asset")}</label><select id="asset" value={assetKey} onChange={(e) => setAssetKey(e.target.value)}>{assets.map((asset) => { const key = assetKeyOf(asset); return <option key={key} value={key}>{asset.type === "native" ? "XLM · Native" : `${asset.code} · ${shortAddress(asset.issuer)}`}</option>; })}{requestAsset && requestAssetKey === assetKey && !heldRequestAsset && <option value={requestAssetKey} disabled>{`${requestAsset.code} · ${shortAddress(requestAsset.issuer)} · not in this wallet`}</option>}</select>{currentAsset.type === "issued" && <span className="field-help issuer-full">Issuer: <code>{currentAsset.issuer}</code></span>}{currentAsset.type === "issued" && <AssetDomainCheck key={`${verificationContextKey}|${assetKey}`} code={currentAsset.code} issuer={currentAsset.issuer} />}</div><div><label htmlFor="amount">{t("amount")}</label><div className="amount-input"><input id="amount" name="amount" type={hideBalances ? "password" : "text"} inputMode="decimal" placeholder="0.00" value={amount} aria-invalid={!!fieldError("amount")} aria-describedby={fieldError("amount") ? "amount-error" : "amount-help"} onChange={(e) => setAmount(e.target.value)} /><span>{currentAsset.code}</span></div>{fieldError("amount") ? <span className="field-error" id="amount-error">{fieldError("amount")}</span> : <span className="field-help" id="amount-help">{t("precision")}</span>}</div></div>

            <label htmlFor="memo-type">Memo</label><select id="memo-type" value={memoType} onChange={(e) => setMemoType(e.target.value as "none" | "text" | "id")}><option value="none">No memo</option><option value="text">Text memo</option><option value="id">ID memo</option></select>
            {memoType !== "none" && <><label htmlFor="payment-memo">{memoType === "text" ? "Memo text (up to 28 UTF-8 bytes)" : "Memo ID (unsigned 64-bit integer)"}</label><input id="payment-memo" autoComplete="off" spellCheck={false} value={memoValue} aria-invalid={!!fieldError("memo")} aria-describedby={fieldError("memo") ? "payment-memo-error" : "payment-memo-help"} onChange={(e) => setMemoValue(e.target.value)} />{fieldError("memo") ? <span className="field-error" id="payment-memo-error">{fieldError("memo")}</span> : <span className="field-help" id="payment-memo-help">Memo values are public and permanently visible on Stellar. Feyo will not trim, shorten or convert this value.</span>}</>}            {fieldError("asset") && <p className="field-error" role="alert">{fieldError("asset")}</p>}
            {isContractDestination(recipient) ? <p>Contract recipient · SAC simulation checks readiness.</p> : <RecipientReadiness
              key={`${verificationContextKey}|${recipient}|${assetKey}`}
              destination={recipient}
              asset={currentAsset}
              contextKey={verificationContextKey}
            />}
            <div className="testnet-lock"><span>◎</span><div><strong>Stellar Testnet</strong><small>{t("networkFixed")}</small></div><span className="lock-label">LOCKED</span></div>
            <button className="create-draft-button" type="submit">{t("createDraft")} <span>→</span></button>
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
        </section></PanelBoundary>

        <div className="workspace-stack">
        <PaymentTemplatesPanel
          recipient={recipient}
          amount={amount}
          asset={currentAsset}
          held={(balances ?? []).filter((balance): balance is Extract<StellarAssetBalance, { kind: "issued" }> => balance.kind === "issued").map((balance) => ({ code: balance.code, issuer: balance.issuer }))}
          onUse={(value) => {
            setRecipient(value.recipient);
            setAmount(value.amount);
            const nextKey = value.asset.type === "native" ? NATIVE_KEY : `issued:${value.asset.code}:${value.asset.issuer}`;
            setAssetKey(nextKey);
            setRequestedAssetKey(value.asset.type === "native" ? null : nextKey);
          }}
        />

        <PanelBoundary title="Trustlines"><DeferredPanel key={`trustline|${verificationContextKey}`} title="trustlines" autoOpen load={loadTrustline} panelProps={{ walletAdapter, source: activeAddress, onVerified: () => setRefreshCount((count) => count + 1) }} /></PanelBoundary>
        <PanelBoundary title="Intent status"><section className="workspace-status" aria-label="Draft lifecycle"><div className="status-intro"><p className="card-kicker">Status</p><h2>{t("intent")}</h2><p>This panel shows local draft status. A submitted payment is checked against its exact Testnet hash above.</p></div><PaymentStatus payment={draft} /></section></PanelBoundary>
        </div>
        <PanelBoundary title="Shared account and contract payments"><ExtendedPaymentPanel key={`extended|${verificationContextKey}|${draftIntent?.intentId ?? "none"}`} wallet={walletAdapter} account={activeAddress} draft={draftIntent} /></PanelBoundary>
        </div>
      </section>
      <section className="workspace-section" id="track" aria-labelledby="track-title">
        <div className="workspace-section-heading"><h2 id="track-title">Track and verify</h2><p>Watch for incoming payments and check any payment against the ledger.</p></div>
        <div className="workspace-grid workspace-grid-wide">
        {activeAddress && <PanelBoundary title="Incoming payments"><DeferredPanel key={`incoming|${verificationContextKey}`} title="incoming payments" autoOpen load={loadIncoming} panelProps={{ account: activeAddress, onVerify: openInVerify }} /></PanelBoundary>}
        <PanelBoundary title="Payment verification"><PaymentVerification key={`${verificationContextKey}|${verifyPrefill?.id ?? 0}`} initialForm={verifyPrefill?.form} /></PanelBoundary>
        </div>
      </section>
      <div id="more-tools">
      <section className="workspace-section" id="tools" aria-labelledby="tools-title">
        <div className="workspace-section-heading"><h2 id="tools-title">More tools</h2><p>Extra Testnet tools. Each one loads only when you open it.</p></div>
        <div className="workspace-tool-grid">
        <PanelBoundary title="Test anchor"><DeferredPanel key="anchor-tool" resetKey={verificationContextKey} title="test anchor" load={loadAnchor} panelProps={{ adapter: walletAdapter, account: activeAddress }} /></PanelBoundary>
        <PanelBoundary title="Path payments"><DeferredPanel key={`path|${verificationContextKey}`} title="path payments" autoOpen={storedTools.path} load={loadPath} panelProps={{ walletAdapter, source: activeAddress, balances }} /></PanelBoundary>
        <PanelBoundary title="Claimable balances"><DeferredPanel key={`claims|${verificationContextKey}`} title="claimable balances" autoOpen={storedTools.claim} load={loadClaims} panelProps={{ address: activeAddress, walletAdapter }} /></PanelBoundary>
        <PanelBoundary title="Refundable payments"><DeferredPanel key={`refundable|${verificationContextKey}`} title="refundable payments" autoOpen={storedTools.refundable} load={loadRefundable} panelProps={{ source: activeAddress, walletAdapter, balances }} /></PanelBoundary>
        <PanelBoundary title="Passkey smart wallet"><DeferredPanel key={`smart-wallet|${verificationContextKey}`} title="passkey smart wallet" autoOpen={storedTools.smart} load={loadSmart} panelProps={{ payer: activeAddress, adapter: walletAdapter }} /></PanelBoundary>
        {activeAddress && <PanelBoundary title="Account statement"><DeferredPanel key={`statement|${verificationContextKey}`} title="account statement" load={loadStatement} panelProps={{ account: activeAddress }} /></PanelBoundary>}

        <div id="backup-settings"><PanelBoundary title="Encrypted backup"><DeferredPanel title="encrypted backup" load={loadBackup} panelProps={{}} /></PanelBoundary></div>

        </div>
      </section>
      </div>
      <footer className="workspace-footer"><span>FEYO · OPEN SOURCE STELLAR FINTECH</span><span>Testnet only · Explicit signing and submission</span><Link href="/app/status">Service status</Link><Link href="/docs/roadmap">Product roadmap ↗</Link></footer>
    </main>
  );
}
