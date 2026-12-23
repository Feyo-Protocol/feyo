"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  createPayMeProfile,
  isIssuedPayMeAsset,
  MAX_PROFILE_ASSETS,
  MAX_PROFILE_DISPLAY_NAME_LENGTH,
  MAX_PROFILE_NOTE_LENGTH,
  parsePayMeProfileFragment,
  payMeAssetKey,
  payMePaymentPath,
  payMeProfileFragment,
  type PayMeAsset,
  type PayMeProfile,
} from "@/lib/payments/pay-me-profile";
import {
  checkAccountHomeDomain,
  describeAccountDomainProof,
  type AccountDomainProofResult,
} from "@/lib/stellar/asset-domain";
import { parseStellarDestination } from "@/lib/stellar/address";
import { PaymentQr } from "@/components/payment/PaymentQr";
import { RecipientWarning } from "@/components/payment/Recipients";

interface IssuedAssetDraft {
  code: string;
  issuer: string;
}

function subscribeHash(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}

const emptySubscribe = () => () => {};

export default function PayMeProfilePage() {
  const fragment = useSyncExternalStore(
    subscribeHash,
    () => window.location.hash,
    () => null,
  );
  const origin = useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => "",
  );

  if (fragment === null) {
    return (
      <main className="workspace-shell">
        <p role="status">Loading profile…</p>
      </main>
    );
  }

  return (
    <main className="workspace-shell">
      <header className="workspace-nav">
        <Link className="workspace-brand" href="/">
          feyo
        </Link>
        <nav aria-label="Pay me profile navigation">
          <Link href="/app">Payment workspace</Link>
          <Link href="/app/requests">Payment requests</Link>
          <Link href="/app/pay-me">Create profile</Link>
        </nav>
        <span className="network-pill">Stellar Testnet</span>
      </header>

      {fragment ? (
        <ProfileViewer key={fragment} fragment={fragment} origin={origin} />
      ) : (
        <ProfileBuilder origin={origin} />
      )}
    </main>
  );
}

function ProfileBuilder({ origin }: { origin: string }) {
  const [displayName, setDisplayName] = useState("");
  const [address, setAddress] = useState("");
  const [acceptXlm, setAcceptXlm] = useState(true);
  const [issuedAssets, setIssuedAssets] = useState<IssuedAssetDraft[]>([]);
  const [note, setNote] = useState("");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const generation = useRef(0);

  function invalidate() {
    generation.current += 1;
    setLink("");
    setError("");
    setFeedback("");
  }

  async function handleGenerate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = ++generation.current;
    setLink("");
    setError("");
    setFeedback("");

    const assets: PayMeAsset[] = [];
    if (acceptXlm) assets.push("XLM");
    for (const draft of issuedAssets) {
      if (draft.code.trim() || draft.issuer.trim()) {
        assets.push({ code: draft.code.trim(), issuer: draft.issuer.trim() });
      }
    }

    const created = createPayMeProfile({
      displayName,
      address,
      assets,
      note,
    });
    if (!created.ok) {
      setError(created.message);
      return;
    }

    try {
      const fragment = await payMeProfileFragment(created.profile);
      if (generation.current !== token) return;
      const base = origin || window.location.origin;
      setLink(`${base}/app/pay-me${fragment}`);
      setFeedback("Pay me profile link created. Everything stays after # and is never sent to Feyo's server.");
    } catch (err) {
      if (generation.current !== token) return;
      setError(err instanceof Error ? err.message : "Could not create profile link.");
    }
  }

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setFeedback("Profile link copied.");
    } catch {
      setFeedback("Could not copy. Select and copy the link below.");
    }
  }

  const totalAssets = (acceptXlm ? 1 : 0) + issuedAssets.length;

  return (
    <>
      <section className="workspace-heading">
        <div>
          <p className="workspace-eyebrow">Pay me profile · Stellar Testnet</p>
          <h1>Create a shareable pay-me profile link.</h1>
          <p>
            Put one Stellar Testnet link in your bio with your display name, public address,
            accepted assets, and QR code. If your account sets a home domain, payers can check
            whether that domain&apos;s <code>stellar.toml</code> lists your account.
          </p>
        </div>
      </section>

      <section className="workspace-card request-panel" aria-labelledby="profile-builder-title">
        <h2 id="profile-builder-title">Build your profile link</h2>
        <p>
          Profile details stay after <code>#</code> in the link and are never stored by Feyo. The
          display name in a link proves nothing by itself — payers always see your full address and
          the home-domain check result.
        </p>

        <form className="draft-form" noValidate onSubmit={(event) => void handleGenerate(event)}>
          <label htmlFor="profile-name">Display name</label>
          <input
            id="profile-name"
            maxLength={MAX_PROFILE_DISPLAY_NAME_LENGTH}
            placeholder="e.g. Ada's Testnet Studio"
            value={displayName}
            onChange={(event) => {
              invalidate();
              setDisplayName(event.target.value);
            }}
          />

          <label htmlFor="profile-address">Recipient Stellar public address</label>
          <input
            id="profile-address"
            autoComplete="off"
            spellCheck={false}
            placeholder="G… or M…"
            value={address}
            onChange={(event) => {
              invalidate();
              setAddress(event.target.value);
            }}
          />

          <fieldset className="request-asset-choice">
            <legend>Accepted assets</legend>
            <label>
              <input
                type="checkbox"
                checked={acceptXlm}
                onChange={(event) => {
                  invalidate();
                  setAcceptXlm(event.target.checked);
                }}
              />{" "}
              XLM (native)
            </label>
          </fieldset>

          {issuedAssets.map((item, index) => (
            <fieldset key={index} className="request-asset-choice">
              <legend>Issued asset {index + 1}</legend>
              <label htmlFor={`profile-asset-code-${index}`}>Exact asset code</label>
              <input
                id={`profile-asset-code-${index}`}
                autoComplete="off"
                spellCheck={false}
                maxLength={12}
                placeholder="USDC"
                value={item.code}
                onChange={(event) => {
                  invalidate();
                  setIssuedAssets((prev) =>
                    prev.map((row, i) => (i === index ? { ...row, code: event.target.value } : row)),
                  );
                }}
              />
              <label htmlFor={`profile-asset-issuer-${index}`}>Full asset issuer address</label>
              <input
                id={`profile-asset-issuer-${index}`}
                autoComplete="off"
                spellCheck={false}
                placeholder="G…"
                value={item.issuer}
                onChange={(event) => {
                  invalidate();
                  setIssuedAssets((prev) =>
                    prev.map((row, i) =>
                      i === index ? { ...row, issuer: event.target.value } : row,
                    ),
                  );
                }}
              />
              <button
                type="button"
                className="refresh-button"
                onClick={() => {
                  invalidate();
                  setIssuedAssets((prev) => prev.filter((_, i) => i !== index));
                }}
              >
                Remove asset
              </button>
            </fieldset>
          ))}

          <div>
            <button
              type="button"
              className="refresh-button"
              disabled={totalAssets >= MAX_PROFILE_ASSETS}
              onClick={() => {
                invalidate();
                setIssuedAssets((prev) => [...prev, { code: "", issuer: "" }]);
              }}
            >
              Add issued asset
            </button>
          </div>

          <label htmlFor="profile-note">Note (optional)</label>
          <input
            id="profile-note"
            maxLength={MAX_PROFILE_NOTE_LENGTH}
            placeholder="e.g. Testnet tips or freelance invoices"
            value={note}
            onChange={(event) => {
              invalidate();
              setNote(event.target.value);
            }}
          />

          <button className="create-draft-button" type="submit">
            Create profile link
          </button>
        </form>

        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {feedback && <p role="status">{feedback}</p>}

        {link && (
          <div className="draft-form" data-testid="generated-profile">
            <label htmlFor="generated-profile-link">Shareable pay-me profile link</label>
            <textarea id="generated-profile-link" readOnly value={link} rows={4} />
            <div className="sent-request-actions">
              <button type="button" className="refresh-button" onClick={() => void copyLink()}>
                Copy profile link
              </button>
              <a className="refresh-button sent-request-link" href={link}>
                Open profile page
              </a>
            </div>
            <PaymentQr value={link} label="QR code for this Testnet pay-me profile" />
          </div>
        )}
      </section>
    </>
  );
}

type ParseState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly profile: PayMeProfile };

type DomainState =
  | { readonly status: "checking" }
  | { readonly status: "done"; readonly result: AccountDomainProofResult };

function ProfileViewer({ fragment, origin }: { fragment: string; origin: string }) {
  const [parsed, setParsed] = useState<ParseState>({ status: "loading" });
  const [domainState, setDomainState] = useState<DomainState>({ status: "checking" });
  const [selectedAssetKey, setSelectedAssetKey] = useState("");
  const [amount, setAmount] = useState("");
  const [payError, setPayError] = useState("");
  const domainController = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void parsePayMeProfileFragment(fragment).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setParsed({ status: "error", message: result.message });
        return;
      }
      setParsed({ status: "ready", profile: result.profile });
      setSelectedAssetKey(payMeAssetKey(result.profile.assets[0]));
    });
    return () => {
      active = false;
    };
  }, [fragment]);

  const profileAddress = parsed.status === "ready" ? parsed.profile.address : null;

  useEffect(() => {
    if (!profileAddress) return;
    domainController.current?.abort();
    const controller = new AbortController();
    domainController.current = controller;
    void checkAccountHomeDomain(profileAddress, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || domainController.current !== controller) return;
      setDomainState({ status: "done", result });
    });
    return () => {
      controller.abort();
    };
  }, [profileAddress]);

  function recheckDomain() {
    if (!profileAddress) return;
    domainController.current?.abort();
    const controller = new AbortController();
    domainController.current = controller;
    setDomainState({ status: "checking" });
    void checkAccountHomeDomain(profileAddress, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || domainController.current !== controller) return;
      setDomainState({ status: "done", result });
    });
  }

  if (parsed.status === "loading") {
    return (
      <section className="workspace-card request-panel">
        <p role="status">Reading pay-me profile…</p>
      </section>
    );
  }

  if (parsed.status === "error") {
    return (
      <section className="workspace-card request-panel" data-testid="profile-error">
        <h1>Cannot open pay-me profile</h1>
        <p className="field-error" role="alert">
          {parsed.message}
        </p>
        <div className="sent-request-actions">
          <Link className="refresh-button sent-request-link" href="/app/pay-me">
            Create a new profile
          </Link>
          <Link className="refresh-button sent-request-link" href="/app">
            Open payment workspace
          </Link>
        </div>
      </section>
    );
  }

  const { profile } = parsed;
  const destination = parseStellarDestination(profile.address);
  const profileUrl = origin ? `${origin}/app/pay-me${fragment}` : `/app/pay-me${fragment}`;
  const selectedAsset =
    profile.assets.find((item) => payMeAssetKey(item) === selectedAssetKey) ?? profile.assets[0];
  const proof =
    domainState.status === "done" ? describeAccountDomainProof(domainState.result) : null;

  function handleContinueToPay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPayError("");
    const result = payMePaymentPath(profile, payMeAssetKey(selectedAsset), amount);
    if (!result.ok) {
      setPayError(result.message);
      return;
    }
    window.location.assign(result.href);
  }

  return (
    <>
      <section
        className="workspace-card request-panel"
        aria-labelledby="profile-view-name"
        data-testid="pay-me-profile"
      >
        <p className="card-kicker">PAY ME PROFILE · STELLAR TESTNET</p>
        <div className="sent-request-head">
          <h1 id="profile-view-name">{profile.displayName}</h1>
          <span
            className={`sent-request-badge ${proof?.badge === "this domain lists this account" ? "open" : "closed"}`}
            data-testid="domain-proof-badge"
          >
            {domainState.status === "checking"
              ? "name not checked"
              : (proof?.badge ?? "name not checked")}
          </span>
        </div>

        <p className="field-help">
          The display name in this link proves nothing on its own. Always confirm the full Stellar
          address below through a trusted channel.
        </p>

        <div data-testid="domain-proof-details" role="status" aria-live="polite">
          {domainState.status === "checking" ? (
            <p>Checking account home domain and stellar.toml…</p>
          ) : proof ? (
            <>
              <p>
                <strong>{proof.statusLabel}</strong> — {proof.detail}
              </p>
              {proof.punycodeWarning && (
                <p className="field-error" role="alert" data-testid="punycode-warning">
                  {proof.punycodeWarning}
                </p>
              )}
            </>
          ) : null}
          <button
            type="button"
            className="refresh-button"
            disabled={domainState.status === "checking"}
            onClick={recheckDomain}
          >
            {domainState.status === "checking" ? "Checking home domain…" : "Recheck home domain"}
          </button>
        </div>

        <dl className="sent-request-details">
          <div>
            <dt>Full Stellar address</dt>
            <dd>
              <code data-testid="profile-full-address">{profile.address}</code>
            </dd>
          </div>
          {destination?.muxedId !== undefined && (
            <>
              <div>
                <dt>Base account</dt>
                <dd>
                  <code>{destination.baseAddress}</code>
                </dd>
              </div>
              <div>
                <dt>Muxed recipient ID</dt>
                <dd>
                  <code>{destination.muxedId}</code>
                </dd>
              </div>
            </>
          )}
          {profile.note && (
            <div>
              <dt>Note</dt>
              <dd>{profile.note}</dd>
            </div>
          )}
        </dl>

        <RecipientWarning address={profile.address} />

        <div>
          <h2>Accepted Testnet assets</h2>
          <ul>
            {profile.assets.map((asset) =>
              isIssuedPayMeAsset(asset) ? (
                <li key={payMeAssetKey(asset)}>
                  <strong>{asset.code}</strong> · full issuer <code>{asset.issuer}</code>
                </li>
              ) : (
                <li key="native:XLM">
                  <strong>XLM</strong> · native asset
                </li>
              ),
            )}
          </ul>
        </div>

        <PaymentQr value={profileUrl} label="QR code for this Testnet pay-me profile" />
      </section>

      <section className="workspace-card request-panel" aria-labelledby="profile-pay-title">
        <h2 id="profile-pay-title">Pay this profile</h2>
        <p>
          Choose an asset and enter an exact amount to open the normal Feyo Testnet payment review
          form. Nothing is drafted, signed, or sent here.
        </p>
        <form className="draft-form" noValidate onSubmit={handleContinueToPay}>
          <label htmlFor="profile-pay-asset">Asset</label>
          <select
            id="profile-pay-asset"
            value={payMeAssetKey(selectedAsset)}
            onChange={(event) => {
              setSelectedAssetKey(event.target.value);
              setPayError("");
            }}
          >
            {profile.assets.map((asset) => {
              const key = payMeAssetKey(asset);
              return (
                <option key={key} value={key}>
                  {isIssuedPayMeAsset(asset) ? `${asset.code} (${asset.issuer})` : "XLM (native)"}
                </option>
              );
            })}
          </select>

          {isIssuedPayMeAsset(selectedAsset) && (
            <p className="field-help">
              Exact asset issuer: <code>{selectedAsset.issuer}</code>
            </p>
          )}

          <label htmlFor="profile-pay-amount">
            Amount in {isIssuedPayMeAsset(selectedAsset) ? selectedAsset.code : "XLM"}
          </label>
          <input
            id="profile-pay-amount"
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              setPayError("");
            }}
          />

          {payError && (
            <p className="field-error" role="alert">
              {payError}
            </p>
          )}

          <button className="create-draft-button" type="submit">
            Continue to payment review
          </button>
        </form>
      </section>
    </>
  );
}
