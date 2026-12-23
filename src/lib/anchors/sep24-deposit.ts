import { TEST_ANCHOR_ORIGIN } from "./sep10";
import { STELLAR_TESTNET_HORIZON_URL } from "../stellar/network";

/**
 * SEP-24 interactive deposit against Stellar's Testnet test anchor only.
 *
 * The sign-in token is passed in and used for the two requests; it is never put into a link, stored
 * or logged. Only `https://testanchor.stellar.org` addresses are used or opened. "Completed" is what
 * the anchor says: the ledger must still be checked before showing that the account received anything.
 */

export type DepositStartError = "wrong_address" | "expired_sign_in" | "unavailable" | "rejected" | "malformed";

export type DepositStartResult =
  | { ok: true; id: string; url: string }
  | { ok: false; code: DepositStartError; message: string };

export interface DepositStartInput {
  transferServer: string;
  token: string;
  account: string;
  assetCode: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;
const fail = (code: DepositStartError, message: string): DepositStartResult => ({ ok: false, code, message });

/** True only for an https address on the test anchor's own origin. */
export function isTestAnchorUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === TEST_ANCHOR_ORIGIN && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

export async function startInteractiveDeposit(input: DepositStartInput): Promise<DepositStartResult> {
  if (!isTestAnchorUrl(input.transferServer)) return fail("wrong_address", "Refused: the transfer server is not the Stellar test anchor.");
  if (!ASSET_CODE.test(input.assetCode)) return fail("rejected", "The asset code is not valid.");
  let response: Response;
  try {
    response = await (input.fetchImpl ?? globalThis.fetch.bind(globalThis))(`${input.transferServer.replace(/\/$/, "")}/transactions/deposit/interactive`, {
      method: "POST",
      headers: { Authorization: `Bearer ${input.token}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ asset_code: input.assetCode, account: input.account, lang: "en" }).toString(),
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: input.signal,
    });
  } catch {
    return fail("unavailable", "The test anchor could not be reached. Try again later.");
  }
  if (response.status === 403) return fail("expired_sign_in", "Your sign-in with the test anchor expired. Sign in again.");
  if (!response.ok) return fail("unavailable", `The test anchor answered with HTTP ${response.status}. Try again later.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return fail("malformed", "The test anchor sent an unreadable answer.");
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (typeof record.id !== "string" || !ID.test(record.id) || typeof record.url !== "string") return fail("malformed", "The test anchor's answer was missing the deposit details.");
  if (!isTestAnchorUrl(record.url)) return fail("wrong_address", "Refused: the anchor asked to open an address outside testanchor.stellar.org.");
  return { ok: true, id: record.id, url: record.url };
}

/** Opens the anchor page after a click. A blocked pop-up is reported so the UI can explain it. */
export function openAnchorWindow(url: string, open: (url: string, target: string, features: string) => unknown): "opened" | "blocked" | "refused" {
  if (!isTestAnchorUrl(url)) return "refused";
  return open(url, "_blank", "noopener,noreferrer") ? "opened" : "blocked";
}

export interface DepositStatusDescription {
  known: boolean;
  /** Plain words for the user. */
  message: string;
  /** True when the anchor will not change this status again. */
  final: boolean;
}

const STATUS: Record<string, { message: string; final: boolean }> = {
  incomplete: { message: "Waiting for you to finish the form on the anchor's page. Use only made-up details there.", final: false },
  pending_user_transfer_start: { message: "The anchor is waiting for the test transfer to begin.", final: false },
  pending_anchor: { message: "The anchor is processing the deposit.", final: false },
  pending_stellar: { message: "The anchor is sending the test asset on Testnet.", final: false },
  pending_external: { message: "The anchor is waiting on an outside step.", final: false },
  pending_trust: { message: "Your account needs a trustline for this asset before it can receive it.", final: false },
  pending_user: { message: "The anchor needs more from you. Return to its page.", final: false },
  completed: { message: "The anchor says this deposit is completed. Check your balance on the ledger before relying on it.", final: true },
  refunded: { message: "The anchor refunded this deposit.", final: true },
  expired: { message: "This deposit expired. Start a new one.", final: true },
  no_market: { message: "The anchor has no market for this deposit.", final: true },
  too_small: { message: "The amount was too small for the anchor.", final: true },
  too_large: { message: "The amount was too large for the anchor.", final: true },
  error: { message: "The anchor reported an error with this deposit.", final: true },
};

export function describeDepositStatus(status: unknown): DepositStatusDescription {
  const known = typeof status === "string" && Object.prototype.hasOwnProperty.call(STATUS, status) ? STATUS[status] : undefined;
  return known ? { known: true, ...known } : { known: false, message: "The anchor reported a status Feyo does not know. Nothing is assumed about this deposit.", final: false };
}

/** Link to the Testnet transaction, only for a well-formed hash. */
export function stellarTransactionLink(hash: unknown): string | null {
  return typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? `https://stellar.expert/explorer/testnet/tx/${hash}` : null;
}

export type DepositLedgerEvidence =
  | { ok: true; message: string; transactionLink: string }
  | { ok: false; message: string };

/** Checks the anchor's hash against a successful Testnet operation for this account and asset. */
export async function readDepositLedgerEvidence(input: { hash: unknown; account: string; assetCode: string; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<DepositLedgerEvidence> {
  if (!stellarTransactionLink(input.hash)) return { ok: false, message: "The anchor did not provide a usable Testnet transaction hash, so the ledger cannot confirm this deposit." };
  const hash = input.hash as string;
  try {
    const response = await (input.fetchImpl ?? globalThis.fetch.bind(globalThis))(`${STELLAR_TESTNET_HORIZON_URL}/transactions/${hash}/operations?limit=200`, { cache: "no-store", signal: input.signal });
    if (!response.ok) return { ok: false, message: response.status === 404 ? "The anchor says completed, but the matching Testnet transaction is not on the ledger." : `The Testnet ledger answered with HTTP ${response.status}.` };
    const body = await response.json() as { _embedded?: { records?: unknown[] } };
    const records = body._embedded?.records;
    if (!Array.isArray(records)) return { ok: false, message: "The Testnet ledger returned an unreadable operation list." };
    const matching = records.some((record) => {
      if (!record || typeof record !== "object") return false;
      const row = record as Record<string, unknown>;
      const destination = row.destination ?? row.to;
      const code = row.asset_type === "native" ? "XLM" : row.asset_code;
      return row.transaction_successful === true && destination === input.account && code === input.assetCode;
    });
    return matching
      ? { ok: true, message: "Ledger shows a successful Testnet operation for this account and asset. This is independent ledger evidence; the anchor's status remains separate.", transactionLink: stellarTransactionLink(hash)! }
      : { ok: false, message: "The anchor says completed, but no successful matching operation for this account and asset was found on Testnet." };
  } catch { return { ok: false, message: "The matching Testnet transaction could not be checked. Do not treat the deposit as received." }; }
}

export const MAX_POLL_ATTEMPTS = 40;
/** Slow, limited polling: 5 s growing to 60 s; null once the limit is reached. */
export function pollDelayMs(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= MAX_POLL_ATTEMPTS) return null;
  return Math.min(60_000, 5_000 * 2 ** Math.min(attempt, 4));
}

export type DepositStatusRead =
  | { ok: true; status: string; transactionLink: string | null }
  | { ok: false; code: DepositStartError; message: string };

export async function readDepositStatus(input: { transferServer: string; token: string; id: string; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<DepositStatusRead> {
  if (!isTestAnchorUrl(input.transferServer)) return { ok: false, code: "wrong_address", message: "Refused: the transfer server is not the Stellar test anchor." };
  if (!ID.test(input.id)) return { ok: false, code: "rejected", message: "The deposit id is not valid." };
  let response: Response;
  try {
    response = await (input.fetchImpl ?? globalThis.fetch.bind(globalThis))(`${input.transferServer.replace(/\/$/, "")}/transaction?id=${encodeURIComponent(input.id)}`, {
      headers: { Authorization: `Bearer ${input.token}` }, redirect: "error", credentials: "omit", cache: "no-store", signal: input.signal,
    });
  } catch {
    return { ok: false, code: "unavailable", message: "The test anchor could not be reached. Try again later." };
  }
  if (response.status === 403) return { ok: false, code: "expired_sign_in", message: "Your sign-in with the test anchor expired. Sign in again." };
  if (!response.ok) return { ok: false, code: "unavailable", message: `The test anchor answered with HTTP ${response.status}. Try again later.` };
  try {
    const body = (await response.json()) as { transaction?: { status?: unknown; stellar_transaction_id?: unknown } };
    if (typeof body?.transaction?.status !== "string") return { ok: false, code: "malformed", message: "The test anchor sent an unreadable status." };
    return { ok: true, status: body.transaction.status, transactionLink: stellarTransactionLink(body.transaction.stellar_transaction_id) };
  } catch {
    return { ok: false, code: "malformed", message: "The test anchor sent an unreadable status." };
  }
}
