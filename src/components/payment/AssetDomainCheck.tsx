"use client";

import { useEffect, useRef, useState } from "react";
import { checkAssetDomain, describeAssetDomainResult, hasPunycodeLabel, type AssetDomainResult } from "@/lib/stellar/asset-domain";

interface AssetDomainCheckProps {
  code: string;
  issuer: string;
}

type ViewState = { status: "idle" } | { status: "checking" } | { status: "done"; result: AssetDomainResult };

/**
 * Optional, user-started SEP-1 lookup. Information only: it never allows or blocks a payment
 * and never replaces the full issuer. Mount it with a key that includes the asset and the
 * wallet context so any change discards the previous answer; a late answer is ignored too.
 */
export function AssetDomainCheck({ code, issuer }: AssetDomainCheckProps) {
  const [state, setState] = useState<ViewState>({ status: "idle" });
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  function run() {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setState({ status: "checking" });
    void checkAssetDomain(code, issuer, { signal: current.signal }).then((result) => {
      if (controller.current === current && !current.signal.aborted) setState({ status: "done", result });
    });
  }

  const description = state.status === "done" ? describeAssetDomainResult(state.result, code) : null;
  const domain = state.status === "done" && "domain" in state.result ? state.result.domain : undefined;

  return (
    <div className="asset-domain-check" data-testid="asset-domain-check">
      <p className="asset-domain-check__intro">Optional: check whether the issuer publishes a home domain that lists this exact asset (SEP-1). Information only; it does not make an asset safe or official.</p>
      <button type="button" className="refresh-button" onClick={run} disabled={state.status === "checking"}>
        {state.status === "checking" ? "Checking issuer domain…" : state.status === "done" ? "Check issuer domain again" : "Check issuer domain"}
      </button>
      <div role="status" aria-live="polite">
        {state.status === "checking" && <p>Reading the issuer account and its stellar.toml…</p>}
        {description && <>
          <p><strong>Result: {description.title}</strong></p>
          <p>{description.detail}</p>
          {domain && hasPunycodeLabel(domain) && <p>This domain uses an internationalised (xn--) name, which can imitate another name. It is shown exactly as published.</p>}
        </>}
      </div>
    </div>
  );
}
