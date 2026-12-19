import { withDeadline, limitedText, limitedJson } from "../async/bounded";
import {
  Keypair, Transaction, TransactionBuilder, WebAuth,
} from "@stellar/stellar-sdk";
import { isValidStellarPublicKey } from "../stellar/address";
import { STELLAR_TESTNET_PASSPHRASE } from "../stellar/network";
import type { WalletProvider, WalletState } from "../../wallet/types";

export const TEST_ANCHOR_ORIGIN = "https://testanchor.stellar.org";
const DOMAIN = "testanchor.stellar.org";
const MAX_RESPONSE = 40_000;

export interface AnchorEndpoints {
  webAuthEndpoint: string;
  transferServer: string;
  signingKey: string;
}
export type AnchorAuthResult =
  | { ok: true; token: string; expiresAt?: number }
  | { ok: false; code: "invalid_metadata" | "invalid_challenge" | "wallet_unavailable" |
    "wallet_changed" | "user_rejected" | "service_unavailable"; message: string };

function safeEndpoint(candidate: string): boolean {
  try {
    const url = new URL(candidate);
    return url.origin === TEST_ANCHOR_ORIGIN && url.username === "" &&
      url.password === "" && url.hash === "" && url.protocol === "https:";
  } catch { return false; }
}

/** Intentionally only accepts the single allowlisted test anchor domain. */
export function parseAnchorToml(text: unknown): AnchorEndpoints | null {
  if (typeof text !== "string" || text.length > 32_768) return null;
  const values = new Map<string,string>();
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const heading = /^\[([A-Za-z0-9_.-]+)\]$/.exec(trimmed);
    if (heading) { section = heading[1]; continue; }
    if (section !== "") continue;
    const match = /^(WEB_AUTH_ENDPOINT|SIGNING_KEY|TRANSFER_SERVER_SEP0024)\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/.exec(trimmed);
    if (match) {
      if (values.has(match[1])) return null;
      values.set(match[1], match[2]);
    }
  }
  const webAuthEndpoint = values.get("WEB_AUTH_ENDPOINT") || "";
  const transferServer = values.get("TRANSFER_SERVER_SEP0024") || "";
  const signingKey = values.get("SIGNING_KEY") || "";
  return safeEndpoint(webAuthEndpoint) && safeEndpoint(transferServer) &&
    isValidStellarPublicKey(signingKey)
    ? { webAuthEndpoint, transferServer, signingKey } : null;
}

async function readMetadata(fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<AnchorEndpoints | null> {
  try {
    const response = await fetchImpl(TEST_ANCHOR_ORIGIN + "/.well-known/stellar.toml", {
      method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal,
    });
    if (!response.ok) return null;
    const text = await limitedText(response, signal!, MAX_RESPONSE);
    if (text.length > MAX_RESPONSE) return null;
    return parseAnchorToml(text);
  } catch { return null; }
}

export async function readTestAnchorMetadata(fetchImpl: typeof fetch = fetch, signal?: AbortSignal, timeoutMs = 10_000): Promise<AnchorEndpoints | null> {
  try { return await withDeadline(signal => readMetadata(fetchImpl, signal), {signal,timeoutMs}); }
  catch { return null; }
}

function failed(code: Extract<AnchorAuthResult, {ok:false}>["code"], message: string): AnchorAuthResult {
  return { ok: false, code, message };
}

/**
 * SEP-10 challenges are server-controlled input. The payment signer never
 * handles them; the separate challenge validator checks all operations,
 * server signature, time bounds and network before invoking a wallet.
 */
export function validateAnchorChallenge(
  challenge: unknown, account: string, endpoints: AnchorEndpoints,
  now: () => number = () => Math.floor(Date.now() / 1000),
): { ok: true; transaction: Transaction } | { ok: false; reason: string } {
  const reject = (reason: string) => ({ok:false as const,reason});
  if (!isValidStellarPublicKey(account) || !isValidStellarPublicKey(endpoints.signingKey))
    return reject("Invalid account or anchor signing key.");
  if (typeof challenge !== "string" || challenge.length > 16_384 || !challenge.length)
    return reject("Malformed SEP-10 challenge.");
  try {
    // WebAuth enforces the protocol's domain, server signature, sequence,
    // time bounds and challenge op semantics. Extra strict checks below
    // prevent passing any payment or mixed-operation envelope to a wallet.
    const parsed = WebAuth.readChallengeTx(
      challenge, endpoints.signingKey, STELLAR_TESTNET_PASSPHRASE, DOMAIN, DOMAIN,
    );
    const tx = parsed.tx;
    if (!(tx instanceof Transaction) || tx.sequence !== "0" || tx.operations.length < 1 ||
      tx.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE ||
      !tx.timeBounds || tx.signatures.length !== 1 ||
      !Keypair.fromPublicKey(endpoints.signingKey).verify(tx.hash(), tx.signatures[0].signature))
      return reject("Challenge network, server signature or sequence is invalid.");
    const start = Number(tx.timeBounds.minTime), end = Number(tx.timeBounds.maxTime);
    const time = now();
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start > time || end <= time || end <= start || end - start > 900)
      return reject("Challenge has invalid or expired time bounds.");
    const first = tx.operations[0];
    if (first.type !== "manageData" || first.source !== account ||
      first.name !== DOMAIN + " auth") return reject("Unexpected authentication source or key.");
    for (const op of tx.operations.slice(1)) {
      if (op.type !== "manageData" || op.source !== endpoints.signingKey)
        return reject("Challenge contains an unexpected operation.");
    }
    if (parsed.clientAccountID !== account || tx.source !== endpoints.signingKey)
      return reject("Challenge account or signing key does not match.");
    return {ok:true,transaction:tx};
  } catch {
    return reject("SEP-10 challenge was rejected before wallet signing.");
  }
}

function stillConnected(provider: WalletProvider, account: string, getWalletState: () => WalletState) {
  const state = getWalletState();
  return state.status === "connected" && state.account?.address === account &&
    state.account.network.networkPassphrase === STELLAR_TESTNET_PASSPHRASE &&
    state.account.network.network.toUpperCase() === "TESTNET" && !!provider.signTransaction;
}

async function confirmWallet(provider: WalletProvider, account: string, getState: () => WalletState) {
  if (!stillConnected(provider, account, getState)) return false;
  try {
    const [connected, address, network] = await Promise.all([
      provider.isConnected(), provider.getAddress(),
      provider.getNetworkDetails ? provider.getNetworkDetails() : provider.getNetwork(),
    ]);
    return !connected.error && connected.isConnected && !address.error &&
      address.address === account && !network.error &&
      network.network.toUpperCase() === "TESTNET" &&
      network.networkPassphrase === STELLAR_TESTNET_PASSPHRASE &&
      stillConnected(provider, account, getState);
  } catch { return false; }
}

export interface AnchorSignInOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => number;
  timeoutMs?: number;
}
/** Explicit human-controlled signature, then token exchange. Token stays in RAM only. */
async function signIn(
  account: string, provider: WalletProvider, getWalletState: () => WalletState,
  options: AnchorSignInOptions = {},
): Promise<AnchorAuthResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  if (!await confirmWallet(provider, account, getWalletState))
    return failed("wallet_changed", "Connect a Stellar Testnet wallet before signing in.");
  const endpoints = await readTestAnchorMetadata(fetchImpl, options.signal);
  if (!endpoints) return failed("invalid_metadata", "Could not validate the test anchor's stellar.toml.");
  if (options.signal?.aborted) return failed("service_unavailable", "Authentication was cancelled.");
  let challenge: unknown;
  try {
    const challengeUrl = new URL(endpoints.webAuthEndpoint);
    challengeUrl.searchParams.set("account", account);
    const response = await fetchImpl(challengeUrl.toString(), {
      method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal: options.signal,
    });
    if (!response.ok) throw Error();
    const body = await limitedJson(response, options.signal!, MAX_RESPONSE);
    challenge = body && typeof body === "object" && "transaction" in body ? body.transaction : null;
  } catch {
    return failed("service_unavailable", "Could not fetch a test anchor authentication challenge.");
  }
  const checked = validateAnchorChallenge(challenge, account, endpoints, options.now);
  if (!checked.ok) return failed("invalid_challenge", checked.reason);
  if (!await confirmWallet(provider, account, getWalletState) || options.signal?.aborted)
    return failed("wallet_changed", "Wallet account or network changed before signing.");
  let signed: Awaited<ReturnType<NonNullable<WalletProvider["signTransaction"]>>>;
  try {
    signed = await provider.signTransaction!(challenge as string, {
      address: account, networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    });
  } catch { return failed("user_rejected", "The wallet declined the test anchor challenge."); }
  if (signed.error || signed.signerAddress !== account || !signed.signedTxXdr)
    return failed("user_rejected", "The wallet did not authorize the test anchor challenge.");
  if (!await confirmWallet(provider, account, getWalletState) || options.signal?.aborted)
    return failed("wallet_changed", "Wallet account or network changed after signing.");
  try {
    const tx = TransactionBuilder.fromXDR(signed.signedTxXdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction) || !tx.hash().every((b,i) => b === checked.transaction.hash()[i]) ||
      tx.signatures.length !== checked.transaction.signatures.length + 1 ||
      !tx.signatures.some((sig) => Keypair.fromPublicKey(account).verify(tx.hash(), sig.signature)))
      return failed("invalid_challenge", "Wallet changed or failed to sign the validated challenge.");
    if (options.signal?.aborted) return failed("service_unavailable", "Authentication was cancelled.");
    const response = await fetchImpl(endpoints.webAuthEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transaction: signed.signedTxXdr }),
      redirect: "error", credentials: "omit", cache: "no-store", signal: options.signal,
    });
    if (!response.ok) throw Error();
    const body = await limitedJson(response, options.signal!, MAX_RESPONSE);
    if (!body || typeof body !== "object" || !("token" in body) ||
      typeof body.token !== "string" || body.token.length < 12 || body.token.length > 8_192)
      throw Error();
    const payload = body.token.split(".");
    let expiresAt: number | undefined;
    if (payload.length === 3) {
      try {
        const parsed: unknown = JSON.parse(atob(payload[1].replace(/-/g, "+").replace(/_/g, "/")));
        if (parsed && typeof parsed === "object" && "exp" in parsed &&
          typeof parsed.exp === "number" && Number.isFinite(parsed.exp)) expiresAt = parsed.exp;
      } catch { /* JWT metadata is informational; the anchor validates the token. */ }
    }
    if (!await confirmWallet(provider, account, getWalletState) || options.signal?.aborted)
      return failed("wallet_changed", "Account or network changed during token exchange.");
    return { ok: true, token: body.token, ...(expiresAt === undefined ? {} : { expiresAt }) };
  } catch {
    return failed("service_unavailable", "The test anchor sign-in exchange was not completed.");
  }
}

export async function signInTestAnchor(account: string, provider: WalletProvider, getWalletState: () => WalletState,
  options: AnchorSignInOptions = {}): Promise<AnchorAuthResult> {
  try { return await withDeadline(signal => signIn(account,provider,getWalletState,{...options,signal}), {...options,timeoutMs:options.timeoutMs ?? 30_000}); }
  catch { return failed("service_unavailable", "Test anchor sign-in was cancelled or timed out; no session was retained."); }
}
