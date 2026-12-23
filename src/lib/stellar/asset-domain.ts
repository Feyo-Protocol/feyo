import { allowsAssetInformationDomain } from "./asset-info-policy";
import { StellarToml } from "@stellar/stellar-sdk";
import { isValidStellarPublicKey, parseStellarDestination } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";

/**
 * Informational SEP-1 link check for a Testnet issued asset.
 *
 * "Linked" means only that the issuer account names a home domain AND that domain's
 * stellar.toml lists the exact code and issuer. Anyone can own a domain, so this never
 * means safe, official or verified, and it must never allow or block a payment.
 */
export type AssetDomainResult =
  | { status: "linked"; domain: string }
  | { status: "not_listed"; domain: string }
  | { status: "no_domain" }
  | { status: "issuer_not_found" }
  | { status: "unavailable"; domain?: string; reason: string }
  | { status: "malformed"; domain?: string; reason: string }
  | { status: "cancelled" };

export interface AssetDomainCheckOptions {
  /** Used for the Horizon issuer read; injected in tests. */
  fetchImpl?: typeof fetch;
  /** Fetches and parses `https://<domain>/.well-known/stellar.toml`; defaults to the Stellar SDK resolver. */
  resolveToml?: (domain: string, timeoutMs: number) => Promise<unknown>;
  horizonUrl?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;
const DEFAULT_TIMEOUT_MS = 10_000;
/** Stellar limits home_domain to 32 bytes. */
const MAX_HOME_DOMAIN_LENGTH = 32;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * Accepts only a plain lowercase ASCII host name with at least two labels and an alphabetic
 * top-level label. Rejects IP addresses, ports, paths, credentials, whitespace, Unicode and
 * uppercase (no repair). Internationalised names must already be in `xn--` form and are shown as-is.
 */
export function isAcceptableHomeDomain(domain: unknown): domain is string {
  if (typeof domain !== "string" || domain.length < 4 || domain.length > MAX_HOME_DOMAIN_LENGTH) return false;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return false;
  return /^[a-z]{2,63}$/.test(labels[labels.length - 1]);
}

/** True when the domain contains an internationalised (punycode) label, which can imitate another name. */
export function hasPunycodeLabel(domain: string): boolean {
  return domain.split(".").some((label) => label.startsWith("xn--"));
}

const defaultResolveToml = (domain: string, timeoutMs: number) =>
  StellarToml.Resolver.resolve(domain, { allowHttp: false, timeout: timeoutMs, allowedRedirects: 0 });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exact, case-sensitive code and issuer match in a parsed stellar.toml `CURRENCIES` list. */
export function listsExactAsset(toml: unknown, code: string, issuer: string): { ok: true; listed: boolean } | { ok: false; reason: string } {
  if (!isRecord(toml)) return { ok: false, reason: "The stellar.toml file is not a table." };
  const currencies = toml.CURRENCIES;
  if (currencies === undefined) return { ok: true, listed: false };
  if (!Array.isArray(currencies)) return { ok: false, reason: "CURRENCIES in stellar.toml is not a list." };
  return { ok: true, listed: currencies.some((entry) => isRecord(entry) && entry.code === code && entry.issuer === issuer) };
}

function cancelledOr<T extends AssetDomainResult>(signal: AbortSignal | undefined, result: T): AssetDomainResult {
  return signal?.aborted ? { status: "cancelled" } : result;
}

export async function checkAssetDomain(code: string, issuer: string, options: AssetDomainCheckOptions = {}): Promise<AssetDomainResult> {
  const { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  if (!ASSET_CODE.test(code) || !isValidStellarPublicKey(issuer)) {
    return { status: "malformed", reason: "The asset code or issuer is not valid." };
  }
  if (signal?.aborted) return { status: "cancelled" };

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const base = options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL;
  const timeout = AbortSignal.timeout(timeoutMs);
  let account: unknown;
  try {
    const response = await fetchImpl(`${base}/accounts/${issuer}`, {
      headers: { Accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 404) return cancelledOr(signal, { status: "issuer_not_found" });
    if (!response.ok) return cancelledOr(signal, { status: "unavailable", reason: `Testnet Horizon answered with HTTP ${response.status}.` });
    account = await response.json();
  } catch {
    return cancelledOr(signal, { status: "unavailable", reason: "Testnet Horizon could not be reached." });
  }
  if (signal?.aborted) return { status: "cancelled" };
  if (!isRecord(account) || account.account_id !== issuer) {
    return { status: "malformed", reason: "Testnet Horizon returned an unexpected issuer account." };
  }

  const domain = account.home_domain;
  if (domain === undefined || domain === "") return { status: "no_domain" };
  if (!isAcceptableHomeDomain(domain)) {
    return { status: "malformed", reason: "The issuer's home domain is not a plain domain name, so it was not fetched." };
  }

  if (!allowsAssetInformationDomain(domain)) {
    return { status: "unavailable", domain, reason: "This issuer domain is not enabled by this site's browser connection policy." };
  }

  let toml: unknown;
  try {
    toml = await (options.resolveToml ?? defaultResolveToml)(domain, timeoutMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/invalid - Parsing error|exceeds allowed size/.test(message)) {
      return cancelledOr(signal, { status: "malformed", domain, reason: /size/.test(message) ? "The stellar.toml file is larger than the 100 KB SEP-1 limit." : "The stellar.toml file is not valid TOML." });
    }
    return cancelledOr(signal, { status: "unavailable", domain, reason: "The stellar.toml file could not be downloaded over HTTPS in time." });
  }
  if (signal?.aborted) return { status: "cancelled" };

  const match = listsExactAsset(toml, code, issuer);
  if (!match.ok) return { status: "malformed", domain, reason: match.reason };
  return match.listed ? { status: "linked", domain } : { status: "not_listed", domain };
}

/** Neutral plain-text wording for each result. Never "verified", "safe" or "official". */
export function describeAssetDomainResult(result: AssetDomainResult, code: string): { title: string; detail: string } {
  switch (result.status) {
    case "linked":
      return { title: `Listed by ${result.domain}`, detail: `The issuer names ${result.domain} as its home domain, and ${result.domain}/.well-known/stellar.toml lists ${code} from this exact issuer. Anyone can own a domain: this does not mean the asset is safe or official.` };
    case "not_listed":
      return { title: `Not listed by ${result.domain}`, detail: `The issuer names ${result.domain} as its home domain, but that domain's stellar.toml does not list ${code} from this exact issuer. An asset with the same code from another issuer does not count.` };
    case "no_domain":
      return { title: "No home domain", detail: "The issuer account does not name a home domain, so there is nothing to compare." };
    case "issuer_not_found":
      return { title: "Issuer account not found", detail: "Testnet Horizon has no account for this issuer address." };
    case "unavailable":
      return { title: "Could not check", detail: `${result.reason} This is not a failed check; try again later.` };
    case "malformed":
      return { title: "Could not read the published information", detail: result.reason };
    case "cancelled":
      return { title: "Check cancelled", detail: "The asset or account changed before the check finished." };
  }
}

export type AccountDomainProofResult =
  | { status: "matched"; domain: string; punycode: boolean }
  | { status: "not_listed"; domain: string; punycode: boolean }
  | { status: "no_domain" }
  | { status: "account_not_found" }
  | { status: "unreachable"; domain?: string; punycode: boolean; reason: string }
  | { status: "malformed"; domain?: string; punycode: boolean; reason: string }
  | { status: "cancelled" };

export interface AccountDomainProofOptions extends AssetDomainCheckOptions {
  /** Override domain connection policy in deterministic unit tests. */
  allowDomain?: (domain: string) => boolean;
}

/** Exact account public key match in a parsed SEP-1 `stellar.toml` `ACCOUNTS` list. */
export function listsAccountInToml(
  toml: unknown,
  account: string,
): { ok: true; listed: boolean } | { ok: false; reason: string } {
  if (!isRecord(toml)) return { ok: false, reason: "The stellar.toml file is not a table." };
  const accounts = toml.ACCOUNTS;
  if (accounts === undefined) return { ok: true, listed: false };
  if (!Array.isArray(accounts)) return { ok: false, reason: "ACCOUNTS in stellar.toml is not a list." };
  return { ok: true, listed: accounts.some((entry) => entry === account) };
}

/**
 * Checks whether a Stellar Testnet account sets a home_domain whose `stellar.toml`
 * explicitly lists this account in `ACCOUNTS`. Reuses the same domain validation,
 * punycode check, and SEP-1 TOML resolver as `checkAssetDomain`.
 */
export async function checkAccountHomeDomain(
  address: string,
  options: AccountDomainProofOptions = {},
): Promise<AccountDomainProofResult> {
  const { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const parsedAddress = parseStellarDestination(address);
  if (!parsedAddress) {
    return { status: "malformed", punycode: false, reason: "The Stellar address is not valid." };
  }
  const baseAddress = parsedAddress.baseAddress;
  if (signal?.aborted) return { status: "cancelled" };

  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const base = options.horizonUrl ?? STELLAR_TESTNET_HORIZON_URL;
  const timeout = AbortSignal.timeout(timeoutMs);
  let account: unknown;
  try {
    const response = await fetchImpl(`${base}/accounts/${baseAddress}`, {
      headers: { Accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status === 404) return signal?.aborted ? { status: "cancelled" } : { status: "account_not_found" };
    if (!response.ok) {
      return signal?.aborted
        ? { status: "cancelled" }
        : { status: "unreachable", punycode: false, reason: `Testnet Horizon answered with HTTP ${response.status}.` };
    }
    account = await response.json();
  } catch {
    return signal?.aborted
      ? { status: "cancelled" }
      : { status: "unreachable", punycode: false, reason: "Testnet Horizon could not be reached." };
  }
  if (signal?.aborted) return { status: "cancelled" };
  if (!isRecord(account) || account.account_id !== baseAddress) {
    return { status: "malformed", punycode: false, reason: "Testnet Horizon returned an unexpected account record." };
  }

  const domain = account.home_domain;
  if (domain === undefined || domain === "") return { status: "no_domain" };
  if (!isAcceptableHomeDomain(domain)) {
    return {
      status: "malformed",
      punycode: false,
      reason: "The account's home domain is not a plain domain name, so it was not fetched.",
    };
  }

  const punycode = hasPunycodeLabel(domain);
  const domainAllowed = options.allowDomain ?? allowsAssetInformationDomain;
  if (!domainAllowed(domain)) {
    return {
      status: "unreachable",
      domain,
      punycode,
      reason: "This home domain is not enabled by this site's browser connection policy.",
    };
  }

  let toml: unknown;
  try {
    toml = await (options.resolveToml ?? defaultResolveToml)(domain, timeoutMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/invalid - Parsing error|exceeds allowed size/.test(message)) {
      return signal?.aborted
        ? { status: "cancelled" }
        : {
            status: "malformed",
            domain,
            punycode,
            reason: /size/.test(message)
              ? "The stellar.toml file is larger than the 100 KB SEP-1 limit."
              : "The stellar.toml file is not valid TOML.",
          };
    }
    return signal?.aborted
      ? { status: "cancelled" }
      : {
          status: "unreachable",
          domain,
          punycode,
          reason: "The stellar.toml file could not be downloaded over HTTPS in time.",
        };
  }
  if (signal?.aborted) return { status: "cancelled" };

  const match = listsAccountInToml(toml, baseAddress);
  if (!match.ok) return { status: "malformed", domain, punycode, reason: match.reason };
  return match.listed
    ? { status: "matched", domain, punycode }
    : { status: "not_listed", domain, punycode };
}

export interface AccountDomainProofDescription {
  /** Exact short badge shown next to the profile display name. */
  readonly badge: "this domain lists this account" | "name not checked";
  /** Distinct status heading for matching, wrong, unreachable, no domain, etc. */
  readonly statusLabel: string;
  readonly detail: string;
  readonly domain?: string;
  readonly punycodeWarning?: string;
}

export function describeAccountDomainProof(
  result: AccountDomainProofResult,
): AccountDomainProofDescription {
  const punycodeWarning =
    "punycode" in result && result.punycode
      ? "Lookalike domain warning: this domain uses an internationalised (xn--) punycode name, which can imitate another domain. Inspect it carefully."
      : undefined;

  switch (result.status) {
    case "matched":
      return {
        badge: "this domain lists this account",
        statusLabel: `Domain match (${result.domain})`,
        detail: `${result.domain} — this domain lists this account in its stellar.toml. Anyone can own a domain, so still check the full Stellar address.`,
        domain: result.domain,
        ...(punycodeWarning ? { punycodeWarning } : {}),
      };
    case "not_listed":
      return {
        badge: "name not checked",
        statusLabel: `Wrong domain (${result.domain})`,
        detail: `The account sets ${result.domain} as its home domain, but ${result.domain}/.well-known/stellar.toml does not list this account.`,
        domain: result.domain,
        ...(punycodeWarning ? { punycodeWarning } : {}),
      };
    case "unreachable":
      return {
        badge: "name not checked",
        statusLabel: result.domain ? `Unreachable domain (${result.domain})` : "Domain check unavailable",
        detail: `Could not reach ${result.domain ?? "Testnet Horizon"}: ${result.reason}`,
        ...(result.domain ? { domain: result.domain } : {}),
        ...(punycodeWarning ? { punycodeWarning } : {}),
      };
    case "no_domain":
      return {
        badge: "name not checked",
        statusLabel: "No home domain",
        detail: "This Testnet account does not set a home domain, so the display name could not be checked against a domain.",
      };
    case "account_not_found":
      return {
        badge: "name not checked",
        statusLabel: "Account not found on Testnet",
        detail: "No funded account was found for this address on Stellar Testnet, so no home domain could be read.",
      };
    case "malformed":
      return {
        badge: "name not checked",
        statusLabel: "Unreadable domain information",
        detail: result.reason,
        ...(result.domain ? { domain: result.domain } : {}),
        ...(punycodeWarning ? { punycodeWarning } : {}),
      };
    case "cancelled":
      return {
        badge: "name not checked",
        statusLabel: "Domain check cancelled",
        detail: "The profile changed before the domain check finished.",
      };
  }
}
