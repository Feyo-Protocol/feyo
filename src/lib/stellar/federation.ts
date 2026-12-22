import { limitedJson, limitedText, withDeadline } from "../async/bounded";
import { isValidStellarPublicKey } from "./address";

/**
 * SEP-2 federation resolution for Testnet payment drafts.
 *
 * Resolution is triggered only by an explicit button press: nothing is looked
 * up while the user types, because that would disclose who is being paid to
 * the domain. The resolved `G...` account is never trusted as a draft
 * destination until the user accepts it in the UI.
 *
 * The Stellar SDK's Federation/StellarToml helpers do not expose the complete
 * operation deadline and streamed response-size limits required here, so the
 * reads use the project's bounded HTTP helpers instead. The HTTPS-only and
 * same-origin/subdomain rules are enforced on the final URL after redirects.
 */

const NAME_PATTERN = /^[A-Za-z0-9_.+@-]{1,64}$/;
const DOMAIN_PATTERN = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const HTTPS_ORIGIN = /^https:\/\/([^/?#:]+)(?::\d{1,5})?(?:[/?#]|$)/;
const TOML_MAX_BYTES = 64_000;
const FEDERATION_MAX_BYTES = 32_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_TIMEOUT_MS = 30_000;

export interface ParsedFederationAddress {
  name: string;
  domain: string;
  address: string;
}

export function parseFederationAddress(input: unknown): ParsedFederationAddress | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  const parts = value.split("*");
  if (parts.length !== 2) return null;
  const [name, domain] = parts;
  if (!NAME_PATTERN.test(name) || !DOMAIN_PATTERN.test(domain)) return null;
  const normalized = domain.toLowerCase();
  return { name, domain: normalized, address: `${name}*${normalized}` };
}

export type FederationResolution =
  | { kind: "resolved"; address: string; name: string; domain: string }
  | { kind: "not_found"; message: string }
  | { kind: "invalid"; message: string }
  | { kind: "no_server"; message: string }
  | { kind: "unavailable"; message: string }
  | { kind: "malformed"; message: string }
  | { kind: "memo_required"; message: string }
  | { kind: "cancelled"; message: string };

export interface ResolveFederationOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hostAllowed(host: string, domain: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  return normalized === domain || normalized.endsWith(`.${domain}`);
}

/** Final URL after redirects must still be HTTPS on the resolved domain. */
function httpsUrlOnDomain(url: string, domain: string): URL | null {
  const match = HTTPS_ORIGIN.exec(url);
  if (!match) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || !hostAllowed(parsed.hostname, domain)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Minimal strict TOML reader for a single quoted FEDERATION_SERVER value. */
export function readFederationServer(toml: string): string | null {
  let found: string | null = null;
  for (const line of toml.split(/\r?\n/)) {
    // FEDERATION_SERVER belongs to the root table, never a later TOML table.
    if (/^\s*\[/.test(line)) break;
    const match = /^\s*FEDERATION_SERVER\s*=\s*"([^"\r\n]+)"\s*(?:#.*)?$/.exec(line);
    if (!match) continue;
    if (found !== null) return null;
    found = match[1];
  }
  return found;
}

async function readBounded(
  url: string,
  domain: string,
  options: ResolveFederationOptions,
  asJson: boolean,
  maxBytes: number
): Promise<{ ok: true; value: unknown } | { ok: false; result: FederationResolution }> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, result: { kind: "unavailable", message: "No fetch implementation is available for federation resolution." } };
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    return { ok: false, result: { kind: "unavailable", message: "Federation read deadline was invalid. Nothing was looked up." } };
  }
  try {
    const payload = await withDeadline(async (signal) => {
      const response = await fetchImpl(url, {
        method: "GET", headers: { Accept: asJson ? "application/json" : "text/plain" }, signal,
        redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      });
      const final = httpsUrlOnDomain(response.url || url, domain);
      if (!final) throw Error("Redirect left HTTPS or the resolved domain.");
      if (!response.ok) {
        const error = Error(`HTTP ${response.status}`) as Error & { status?: number };
        error.status = response.status;
        throw error;
      }
      return asJson
        ? await limitedJson(response, signal, maxBytes)
        : await limitedText(response, signal, maxBytes);
    }, { signal: options.signal, timeoutMs });
    return { ok: true, value: payload };
  } catch (error) {
    if (options.signal?.aborted) {
      return { ok: false, result: { kind: "cancelled", message: "Federation lookup was cancelled." } };
    }
    const status = error instanceof Error && typeof (error as Error & { status?: number }).status === "number"
      ? (error as Error & { status?: number }).status : undefined;
    if (status === 404) return { ok: false, result: { kind: asJson ? "not_found" : "no_server", message: asJson ? "The federation server has no record for that name." : "The domain does not publish a federation server." } };
    if (status !== undefined && (status === 408 || status === 429 || status >= 500)) {
      return { ok: false, result: { kind: "unavailable", message: `The federation server returned HTTP ${status}. Try again later.` } };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/too large|size/i.test(message)) {
      return { ok: false, result: { kind: "malformed", message: "The federation response exceeded the size limit and was discarded." } };
    }
    return { ok: false, result: { kind: "unavailable", message: `The federation lookup could not be completed: ${message}` } };
  }
}

/**
 * Resolves `name*domain` to one exact Stellar account. A memo in the record is
 * blocked rather than dropped: Feyo cannot add a memo in this milestone.
 */
export async function resolveFederationAddress(
  input: unknown,
  options: ResolveFederationOptions = {}
): Promise<FederationResolution> {
  const parsed = parseFederationAddress(input);
  if (!parsed) {
    return { kind: "invalid", message: "Enter a federation address in the form name*example.com." };
  }
  if (options.signal?.aborted) return { kind: "cancelled", message: "Federation lookup was cancelled." };

  const toml = await readBounded(`https://${parsed.domain}/.well-known/stellar.toml`, parsed.domain, options, false, TOML_MAX_BYTES);
  if (!toml.ok) return toml.result;
  if (typeof toml.value !== "string") {
    return { kind: "malformed", message: "The domain's stellar.toml could not be read as text." };
  }
  const server = readFederationServer(toml.value);
  if (!server) {
    return { kind: "no_server", message: "This domain does not publish a FEDERATION_SERVER in its stellar.toml." };
  }
  const serverUrl = httpsUrlOnDomain(server, parsed.domain);
  if (!serverUrl) {
    return { kind: "no_server", message: "The published FEDERATION_SERVER is not an HTTPS URL on this domain and was refused." };
  }

  serverUrl.searchParams.set("type", "name");
  serverUrl.searchParams.set("q", parsed.address);
  const record = await readBounded(serverUrl.toString(), parsed.domain, options, true, FEDERATION_MAX_BYTES);
  if (!record.ok) return record.result;
  if (!isRecord(record.value)) {
    return { kind: "malformed", message: "The federation response was not an object." };
  }
  if (typeof record.value.stellar_address !== "string" || parseFederationAddress(record.value.stellar_address)?.address !== parsed.address) {
    return { kind: "malformed", message: "The federation response did not identify the requested Stellar address. No draft was changed." };
  }
  const memo = record.value.memo;
  const memoType = record.value.memo_type;
  if ((memo !== undefined && memo !== "") || (memoType !== undefined && memoType !== "" && memoType !== "none")) {
    return { kind: "memo_required", message: "This federation address includes a memo. Feyo cannot add that memo to a payment yet, so the address was not accepted." };
  }
  if (!isValidStellarPublicKey(record.value.account_id)) {
    return { kind: "malformed", message: "The federation server returned an invalid or muxed account. No draft was changed." };
  }
  return { kind: "resolved", address: record.value.account_id, name: parsed.name, domain: parsed.domain };
}

