"use client";

import { createCheckoutLink, type CreateCheckoutLinkResult } from "../../../../packages/checkout";
import {
  createTestnetHorizonVerificationClient,
  isVerifiedTestnetPaymentEvidence,
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
  type TestnetPaymentVerificationFormInput,
  type TestnetPaymentVerificationResult,
} from "../../../../packages/verifier";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPlaygroundSnippets } from "./snippets";

const exampleHash = "ab".repeat(32);
const exampleSource = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const exampleDestination = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";

interface RequestFields {
  pageUrl: string;
  destination: string;
  amount: string;
  assetType: "native" | "issued";
  assetCode: string;
  issuer: string;
}

const initialRequest: RequestFields = {
  pageUrl: "https://shop.example/checkout/order-42",
  destination: exampleDestination,
  amount: "12.50",
  assetType: "native",
  assetCode: "",
  issuer: "",
};

const initialVerification: TestnetPaymentVerificationFormInput = {
  transactionHash: exampleHash,
  source: exampleSource,
  destination: exampleDestination,
  amount: "12.5",
  assetType: "native",
  assetCode: "",
  issuer: "",
};

const fieldClass = "mt-1 block w-full min-w-0 rounded-lg border border-[var(--line)] bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]";
const labelClass = "block text-sm font-semibold text-[var(--foreground)]";
const buttonClass = "rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white hover:opacity-90 disabled:cursor-wait disabled:opacity-60";
const secondaryButtonClass = "rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--accent-soft)]";

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function invalidResult(issues: Array<{ message: string }>): TestnetPaymentVerificationResult {
  return {
    status: "invalid_request",
    network: "testnet",
    issues: issues.map((issue) => issue.message),
    message: "Check the expected payment details. No Horizon request was made.",
  };
}

function Snippet({ title, code, onCopy }: { title: string; code: string; onCopy: (text: string, title: string) => void }) {
  return (
    <section className="min-w-0" aria-label={`${title} code example`}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="m-0 text-sm font-bold text-[var(--foreground)]">{title}</h4>
        <button type="button" className={secondaryButtonClass} onClick={() => onCopy(code, title)}>Copy {title} code</button>
      </div>
      <pre className="m-0 max-w-full overflow-x-auto rounded-xl border border-[var(--line)] bg-[#14201a] p-4 text-xs leading-6 text-[#e8f4eb]"><code>{code}</code></pre>
    </section>
  );
}

export default function Playground() {
  const [request, setRequest] = useState(initialRequest);
  const [requestResult, setRequestResult] = useState<CreateCheckoutLinkResult | null>(null);
  const [verification, setVerification] = useState(initialVerification);
  const [verificationResult, setVerificationResult] = useState<TestnetPaymentVerificationResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  const controllerRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);

  const snippets = useMemo(() => createPlaygroundSnippets({ request, verification }), [request, verification]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  function changeRequest<K extends keyof RequestFields>(field: K, value: RequestFields[K]) {
    setRequest((current) => ({ ...current, [field]: value }));
    setRequestResult(null);
  }

  function changeVerification<K extends keyof TestnetPaymentVerificationFormInput>(field: K, value: TestnetPaymentVerificationFormInput[K]) {
    controllerRef.current?.abort();
    controllerRef.current = null;
    runIdRef.current += 1;
    setChecking(false);
    setVerificationResult(null);
    setVerification((current) => ({
      ...current,
      [field]: value,
      ...(field === "assetType" && value === "native" ? { assetCode: "", issuer: "" } : {}),
    }));
  }

  function createRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const asset = request.assetType === "native" ? "XLM" : { code: request.assetCode, issuer: request.issuer };
    setRequestResult(createCheckoutLink(request.pageUrl, request.destination, request.amount, asset));
  }

  async function verifyPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    controllerRef.current?.abort();
    controllerRef.current = null;
    const currentRun = ++runIdRef.current;
    const prepared = prepareTestnetPaymentVerification(verification);
    if (!prepared.ok) {
      setChecking(false);
      setVerificationResult(invalidResult(prepared.issues));
      return;
    }

    const controller = new AbortController();
    controllerRef.current = controller;
    setChecking(true);
    setVerificationResult(null);
    const result = await verifyTestnetPaymentWithTimeout(prepared.expected, {
      client: createTestnetHorizonVerificationClient(),
      signal: controller.signal,
    }).catch((): TestnetPaymentVerificationResult => ({
      status: "unavailable",
      network: "testnet",
      transactionHash: prepared.expected.transactionHash,
      stage: "transaction",
      message: "The Testnet check could not be completed. Try again later.",
    }));
    if (runIdRef.current !== currentRun || controller.signal.aborted) return;
    controllerRef.current = null;
    setChecking(false);
    setVerificationResult(result);
  }

  async function copySnippet(text: string, title: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyNotice(`${title} code copied.`);
    } catch {
      setCopyNotice(`Could not copy ${title} code. Select it and copy manually.`);
    }
  }

  const trustedVerified = verificationResult?.status === "verified" && isVerifiedTestnetPaymentEvidence(verificationResult.evidence);
  const resultMessage = verificationResult?.status === "verified"
    ? "Horizon reports a successful Testnet transaction with an exact matching payment operation."
    : verificationResult?.message;

  return (
    <div className="my-8 grid min-w-0 gap-8">
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-5 sm:p-7" aria-labelledby="request-playground-title">
        <p className="m-0 text-xs font-bold uppercase tracking-widest text-[var(--muted)]">Example data · local request construction</p>
        <h2 id="request-playground-title" className="mt-2">Create a Testnet request link</h2>
        <p className="mt-2 text-sm">This uses <code>createCheckoutLink</code> from the checkout kit. A generated link is an unauthenticated, reusable request—not an invoice or proof of payment.</p>
        <form className="mt-5 grid min-w-0 gap-4 sm:grid-cols-2" noValidate onSubmit={createRequest}>
          <label className={`${labelClass} sm:col-span-2`}>
            Checkout page URL
            <input className={fieldClass} type="url" value={request.pageUrl} onChange={(event) => changeRequest("pageUrl", event.target.value)} autoComplete="url" />
          </label>
          <label className={labelClass}>
            Recipient G-address
            <input className={fieldClass} value={request.destination} onChange={(event) => changeRequest("destination", event.target.value)} autoComplete="off" />
          </label>
          <label className={labelClass}>
            Exact amount
            <input className={fieldClass} inputMode="decimal" value={request.amount} onChange={(event) => changeRequest("amount", event.target.value)} />
          </label>
          <label className={labelClass}>
            Asset type
            <select className={fieldClass} value={request.assetType} onChange={(event) => changeRequest("assetType", event.target.value as RequestFields["assetType"])}>
              <option value="native">Native XLM</option>
              <option value="issued">Issued asset</option>
            </select>
          </label>
          {request.assetType === "issued" && <>
            <label className={labelClass}>
              Exact asset code
              <input className={fieldClass} value={request.assetCode} onChange={(event) => changeRequest("assetCode", event.target.value)} />
            </label>
            <label className={labelClass}>
              Issuer G-address
              <input className={fieldClass} value={request.issuer} onChange={(event) => changeRequest("issuer", event.target.value)} autoComplete="off" />
            </label>
          </>}
          <div className="sm:col-span-2">
            <button className={buttonClass} type="submit">Create request link</button>
          </div>
        </form>
        {requestResult && <div className="mt-5 min-w-0" aria-live="polite">
          <h3 className="text-base font-bold">Exact checkout result object</h3>
          <pre className="max-w-full overflow-x-auto rounded-xl border border-[var(--line)] bg-[#14201a] p-4 text-xs leading-6 text-[#e8f4eb]"><code>{formatJson(requestResult)}</code></pre>
          {requestResult.ok && <p className="break-all text-sm"><strong>Request URL:</strong> <code>{requestResult.url}</code></p>}
        </div>}
      </section>

      <section className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-5 sm:p-7" aria-labelledby="verification-playground-title">
        <p className="m-0 text-xs font-bold uppercase tracking-widest text-[var(--muted)]">Example data · read-only Horizon lookup</p>
        <h2 id="verification-playground-title" className="mt-2">Verify an exact Testnet payment</h2>
        <p className="mt-2 text-sm">Example values are prefilled, not saved. Testnet resets can remove old transactions; the sample hash may return <code>not_found</code>. Paste current transaction details to try another check. Submitting makes bounded public Horizon reads only—no wallet, signing, or broadcast.</p>
        <form className="mt-5 grid min-w-0 gap-4 sm:grid-cols-2" noValidate aria-busy={checking} onSubmit={(event) => void verifyPayment(event)}>
          <label className={`${labelClass} sm:col-span-2`}>
            Transaction hash
            <input className={fieldClass} value={verification.transactionHash} onChange={(event) => changeVerification("transactionHash", event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className={labelClass}>
            Expected source G-address
            <input className={fieldClass} value={verification.source} onChange={(event) => changeVerification("source", event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className={labelClass}>
            Expected destination G-address
            <input className={fieldClass} value={verification.destination} onChange={(event) => changeVerification("destination", event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className={labelClass}>
            Exact amount
            <input className={fieldClass} inputMode="decimal" value={verification.amount} onChange={(event) => changeVerification("amount", event.target.value)} />
          </label>
          <label className={labelClass}>
            Asset type
            <select className={fieldClass} value={verification.assetType} onChange={(event) => changeVerification("assetType", event.target.value as TestnetPaymentVerificationFormInput["assetType"])}>
              <option value="native">Native XLM</option>
              <option value="issued">Issued asset</option>
            </select>
          </label>
          {verification.assetType === "issued" && <>
            <label className={labelClass}>
              Exact asset code
              <input className={fieldClass} value={verification.assetCode} onChange={(event) => changeVerification("assetCode", event.target.value)} />
            </label>
            <label className={labelClass}>
              Issuer G-address
              <input className={fieldClass} value={verification.issuer} onChange={(event) => changeVerification("issuer", event.target.value)} autoComplete="off" spellCheck={false} />
            </label>
          </>}
          <div className="sm:col-span-2">
            <button className={buttonClass} type="submit" disabled={checking}>{checking ? "Checking Testnet…" : "Verify expected payment"}</button>
          </div>
        </form>
        {verificationResult && <div className="mt-5 min-w-0" aria-live="polite" data-verification-status={verificationResult.status}>
          <h3 className="text-base font-bold" tabIndex={-1}>
            {trustedVerified ? "Verified · Testnet" : `Result: ${verificationResult.status.replaceAll("_", " ")}`}
          </h3>
          <p className="text-sm">{resultMessage}</p>
          <pre className="max-w-full overflow-x-auto rounded-xl border border-[var(--line)] bg-[#14201a] p-4 text-xs leading-6 text-[#e8f4eb]"><code>{formatJson(verificationResult)}</code></pre>
        </div>}
      </section>

      <section className="rounded-2xl border border-[var(--line)] bg-[var(--panel)] p-5 sm:p-7" aria-labelledby="code-playground-title">
        <p className="m-0 text-xs font-bold uppercase tracking-widest text-[var(--muted)]">Live snippets · values update as you edit</p>
        <h2 id="code-playground-title" className="mt-2">Copy code for your integration</h2>
        <p className="mt-2 text-sm">Checkout code follows the request form; verifier and curl code follow the verification form. Strings are emitted as quoted data, not interpolated executable fragments. The curl example expects a verify server that you run yourself at <code>127.0.0.1:8787</code>.</p>
        <div className="mt-5 grid min-w-0 gap-6">
          <Snippet title="Checkout kit" code={snippets.checkout} onCopy={copySnippet} />
          <Snippet title="Verifier" code={snippets.verifier} onCopy={copySnippet} />
          <Snippet title="curl" code={snippets.curl} onCopy={copySnippet} />
        </div>
        <p role="status" aria-live="polite" className="text-sm">{copyNotice}</p>
      </section>
    </div>
  );
}
