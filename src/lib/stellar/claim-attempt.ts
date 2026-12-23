import { Account, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { CLAIMABLE_ID, evaluateClaimCondition, parseClaimableBalance, type ClaimableBalance } from "./claimable-balances";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { isValidStellarPublicKey } from "./address";
import { paymentSignerError } from "./signers";
import { amountToStroops } from "./statement";
import { hasOtherTestnetAttempt, claimAttemptStorageKey } from "./attempt-keys";
import type { WalletProvider } from "../../wallet/types";
import { calculateSpendableXlm, formatStroopsAsXlm } from "./spendable-xlm";
import { isSavedAttemptFromBeforeReset } from "./testnet-reset";

type ReadOptions = { fetchImpl?: typeof fetch; signal?: AbortSignal; now?: () => Date };
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Result<T> = { ok: true; value: T } | { ok: false; message: string };
const failed = (message: string): { ok: false; message: string } => ({ ok: false, message });
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown): bigint => {
  if ((typeof v !== "string" && typeof v !== "number") || !/^\d{1,19}$/.test(String(v)) || (typeof v === "number" && !Number.isSafeInteger(v))) throw Error("Malformed integer");
  return BigInt(v);
};
const units = (v: unknown) => { if (typeof v !== "string") throw Error("Malformed amount"); return amountToStroops(v); };

const clock = (o: ReadOptions) => BigInt(Math.floor((o.now?.() ?? new Date()).getTime() / 1000));

/** The request and response body share a deadline, even when a fixture ignores abort. */
async function horizon(path: string, options: ReadOptions, signedXdr?: string): Promise<{ status: number; body: unknown }> {
  if (options.signal?.aborted) throw Error("Cancelled");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      cancel = () => { controller.abort(); reject(Error("Cancelled or timed out")); };
      timer = setTimeout(cancel, 10000);
      options.signal?.addEventListener("abort", cancel, { once: true });
    });
    return await Promise.race([deadline, (async () => {
      const response = await (options.fetchImpl ?? fetch)(STELLAR_TESTNET_HORIZON_URL + path, {
        method: signedXdr ? "POST" : "GET", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: signedXdr ? { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" } : { Accept: "application/json" },
        body: signedXdr ? new URLSearchParams({ tx: signedXdr }) : undefined,
      });
      return { status: response.status, body: response.ok ? await response.json() : null };
    })()]);
  } finally { if (timer) clearTimeout(timer); if (cancel) options.signal?.removeEventListener("abort", cancel); controller.abort(); }
}

export interface ClaimPreview {
  source: string; balance: ClaimableBalance; unsignedXdr: string; hash: string; fee: string; sequence: string; expires: string;
}
const reviewed = new WeakMap<ClaimPreview, string>();
const isReviewed = (preview: ClaimPreview) => reviewed.get(preview) === JSON.stringify(preview);
const sameBalance = (a: ClaimableBalance, b: ClaimableBalance) => a.id === b.id && a.amount === b.amount &&
  a.asset.code === b.asset.code && a.asset.issuer === b.asset.issuer && a.asset.type === b.asset.type &&
  a.sponsor === b.sponsor && a.createdAt === b.createdAt && JSON.stringify(a.condition) === JSON.stringify(b.condition);

async function preflight(source: string, balance: ClaimableBalance, options: ReadOptions, feeBid?: bigint) {
  if (!isValidStellarPublicKey(source) || !CLAIMABLE_ID.test(balance.id)) throw Error("Invalid source or balance ID.");
  const [claim, account, fees, ledgers] = await Promise.all([
    horizon("/claimable_balances/" + balance.id, options), horizon("/accounts/" + source, options),
    horizon("/fee_stats", options), horizon("/ledgers?order=desc&limit=1", options),
  ]);
  const current = parseClaimableBalance(claim.body, source);
  if (claim.status !== 200 || !current || !sameBalance(current, balance)) throw Error("The claimable balance changed or is no longer available.");
  if (evaluateClaimCondition(current.condition, current.createdAt, clock(options)).state !== "can_claim_now") throw Error("This claim condition is not currently satisfied.");
  if (!isRecord(account.body) || account.body.account_id !== source || !Array.isArray(account.body.balances) || paymentSignerError(account.body, source)) throw Error("Unable to verify account and single-key signing authority.");
  const a = account.body;
  if (!isRecord(fees.body) || !isRecord(fees.body.fee_charged) || !isRecord(ledgers.body) || !isRecord(ledgers.body._embedded) || !Array.isArray(ledgers.body._embedded.records) || ledgers.body._embedded.records.length !== 1 || !isRecord(ledgers.body._embedded.records[0])) throw Error("Could not determine Testnet fee and reserve.");
  const fee = [BigInt(100), integer(fees.body.last_ledger_base_fee), integer(fees.body.fee_charged.p70)].reduce((x, y) => x > y ? x : y);
  if (fee > BigInt(100000) || (feeBid !== undefined && fee > feeBid)) throw Error("The current fee exceeds the reviewed fee ceiling. Nothing was submitted.");
  const bid = feeBid ?? fee;
  const native = (a.balances as unknown[]).filter(x => isRecord(x) && x.asset_type === "native");
  if (native.length !== 1 || !isRecord(native[0])) throw Error("Native XLM balance is missing.");
  const spendable = calculateSpendableXlm({ balance: native[0].balance, sellingLiabilities: native[0].selling_liabilities,
    subentryCount: a.subentry_count, numSponsoring: a.num_sponsoring, numSponsored: a.num_sponsored,
    baseReserveInStroops: ledgers.body._embedded.records[0].base_reserve_in_stroops });
  if (!spendable || spendable.spendableStroops < bid) throw Error(`Not enough available XLM for reserve and fee; ${spendable ? formatStroopsAsXlm(spendable.spendableStroops) : "unknown"} XLM is spendable.`);
  if (current.asset.type === "issued") {
    const lines = (a.balances as unknown[]).filter(x => isRecord(x) && x.asset_code === current.asset.code && x.asset_issuer === current.asset.issuer && x.asset_type === (current.asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12"));
    if (lines.length !== 1 || !isRecord(lines[0]) || lines[0].is_authorized !== true) throw Error("No fully authorized trustline for this exact asset. Unknown issued assets may be spam; do not add trustlines just to claim them.");
    if (units(lines[0].limit) - units(lines[0].balance) - units(lines[0].buying_liabilities) < units(current.amount)) throw Error("Insufficient trustline capacity.");
  }
  if (typeof a.sequence !== "string" || !/^\d{1,19}$/.test(a.sequence)) throw Error("Invalid account sequence.");
  return { sequence: a.sequence, fee: bid.toString() };
}

function matchingEnvelope(preview: ClaimPreview, xdr: string, signed: boolean): Transaction | null {
  try {
    if (xdr.length > 20000) return null;
    const tx = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(tx instanceof Transaction) || tx.source !== preview.source || tx.sequence !== preview.sequence ||
        tx.fee !== preview.fee || tx.memo.type !== "none" || !tx.timeBounds || tx.timeBounds.maxTime !== preview.expires ||
        tx.operations.length !== 1 || hex(tx.hash()) !== preview.hash || tx.signatures.length !== (signed ? 1 : 0)) return null;
    const op = tx.operations[0];
    if (op.type !== "claimClaimableBalance" || op.source !== undefined || op.balanceId !== preview.balance.id) return null;
    if (signed && !Keypair.fromPublicKey(preview.source).verify(tx.hash(), tx.signatures[0].signature)) return null;
    return tx;
  } catch { return null; }
}
export async function prepareClaim(source: string, balance: ClaimableBalance, options: ReadOptions = {}): Promise<Result<ClaimPreview>> {
  try {
    const check = await preflight(source, balance, options);
    const now = clock(options);
    // A one-minute envelope, further shortened to the first false boundary.
    let expires = now + BigInt(60);
    for (let t = now + BigInt(1); t <= expires; t += BigInt(1)) {
      if (evaluateClaimCondition(balance.condition, balance.createdAt, t).state !== "can_claim_now") { expires = t - BigInt(1); break; }
    }
    if (expires <= now + BigInt(5)) return failed("The claim condition expires too soon to safely review.");
    const tx = new TransactionBuilder(new Account(source, check.sequence), {
      fee: check.fee, networkPassphrase: STELLAR_TESTNET_PASSPHRASE, timebounds: { minTime: now.toString(), maxTime: expires.toString() },
    }).addOperation(Operation.claimClaimableBalance({ balanceId: balance.id })).build();
    const preview = { source, balance, unsignedXdr: tx.toXDR(), hash: hex(tx.hash()), fee: tx.fee, sequence: tx.sequence, expires: expires.toString() };
    if (!matchingEnvelope(preview, preview.unsignedXdr, false)) return failed("The unsigned envelope did not match the requested claim.");
    reviewed.set(preview, JSON.stringify(preview));
    return { ok: true, value: preview };
  } catch (error) { return failed(error instanceof Error ? error.message : "Could not prepare a claim."); }
}
export async function signReviewedClaim(preview: ClaimPreview, provider: WalletProvider, confirmWallet: () => Promise<boolean>, approved: boolean, options: ReadOptions = {}): Promise<Result<string>> {
  try {
    if (!approved || !isReviewed(preview) || !matchingEnvelope(preview, preview.unsignedXdr, false) || !provider.signTransaction) return failed("An explicitly reviewed claim and available wallet are required.");
    if (!await confirmWallet() || options.signal?.aborted || clock(options) >= BigInt(preview.expires)) return failed("Wallet changed or review expired.");
    const check = await preflight(preview.source, preview.balance, options, BigInt(preview.fee));
    if (BigInt(check.sequence) + BigInt(1) !== BigInt(preview.sequence) || !await confirmWallet() || options.signal?.aborted || clock(options) >= BigInt(preview.expires)) return failed("Sequence, wallet or claim condition changed.");
    const result = await provider.signTransaction(preview.unsignedXdr, { address: preview.source, networkPassphrase: STELLAR_TESTNET_PASSPHRASE });
    if (result.error) return failed(result.error.code === -4 ? "Signature declined. Nothing was submitted." : "Wallet could not sign. Nothing was submitted.");
    if (options.signal?.aborted || !await confirmWallet() || result.signerAddress !== preview.source || !matchingEnvelope(preview, result.signedTxXdr, true) || clock(options) >= BigInt(preview.expires)) return failed("Wallet returned a changed, expired or invalid claim. Nothing was submitted.");
    return { ok: true, value: result.signedTxXdr };
  } catch { return failed("Wallet could not authorize the reviewed claim. Nothing was submitted."); }
}
export interface ClaimAttempt { preview: ClaimPreview; signedXdr: string; broadcastRequested: boolean }
export function readClaimAttempt(storage: Pick<Storage, "getItem">, source: string): Result<ClaimAttempt | null> {
  try {
    const raw = storage.getItem(claimAttemptStorageKey(source));
    if (raw === null) return { ok: true, value: null };
    if (raw.length > 50000) return failed("Stored claim cannot be validated.");
    const attempt = JSON.parse(raw) as ClaimAttempt;
    if (attempt.preview.source !== source || typeof attempt.broadcastRequested !== "boolean" || !matchingEnvelope(attempt.preview, attempt.preview.unsignedXdr, false) || !matchingEnvelope(attempt.preview, attempt.signedXdr, true)) return failed("Stored claim cannot be validated.");
    return { ok: true, value: attempt };
  } catch { return failed("Stored claim cannot be read. Do not submit another transaction."); }
}
function save(storage: StorageAccess, attempt: ClaimAttempt) {
  const key = claimAttemptStorageKey(attempt.preview.source);
  const text = JSON.stringify(attempt);
  storage.setItem(key, text);
  if (storage.getItem(key) !== text) throw Error("Could not persist attempt");
}
async function locked<T>(source: string, work: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    if (!navigator.locks?.request) return failed("This browser cannot coordinate attempts across tabs.");
    return await navigator.locks.request("feyo:testnet:submit:" + source, { mode: "exclusive" }, work);
  } catch { return failed("Could not coordinate or persist the claim attempt."); }
}
export async function saveClaimAttempt(storage: StorageAccess, preview: ClaimPreview, signedXdr: string): Promise<Result<ClaimAttempt>> {
  return locked(preview.source, async () => {
    const existing = readClaimAttempt(storage, preview.source);
    if (!existing.ok || existing.value || hasOtherTestnetAttempt(storage, preview.source, claimAttemptStorageKey(preview.source))) return failed("Resolve the existing transaction attempt first.");
    if (!isReviewed(preview) || clock({}) >= BigInt(preview.expires) || !matchingEnvelope(preview, signedXdr, true)) return failed("The signed envelope does not match the reviewed claim.");
    const attempt = { preview, signedXdr, broadcastRequested: false };
    save(storage, attempt);
    return { ok: true, value: attempt };
  });
}
type ClaimOutcome = "confirmed" | "failed" | "absent" | "uncertain";
async function lookup(attempt: ClaimAttempt, options: ReadOptions): Promise<ClaimOutcome> {
  try {
    const { preview } = attempt;
    const response = await horizon("/transactions/" + preview.hash, options);
    if (response.status === 404) return "absent";
    const tx = response.body;
    if (response.status !== 200 || !isRecord(tx) || tx.hash !== preview.hash || !Number.isSafeInteger(tx.ledger) || Number(tx.ledger) <= 0 ||
        typeof tx.envelope_xdr !== "string" || !matchingEnvelope(preview, tx.envelope_xdr, true) || typeof tx.successful !== "boolean") return "uncertain";
    return tx.successful ? "confirmed" : "failed";
  } catch { return "uncertain"; }
}
/** Reconcile before any POST; an ambiguous broadcast is never automatically retried. */
export async function resolveClaimAttempt(storage: StorageAccess, source: string, submit: boolean, confirmWallet: () => Promise<boolean>, options: ReadOptions = {}): Promise<Result<ClaimOutcome | "expired">> {
  return locked(source, async () => {
    const stored = readClaimAttempt(storage, source);
    if (!stored.ok || !stored.value) return failed("No valid saved claim.");
    const attempt = stored.value;
    const outcome = await lookup(attempt, options);
    if (outcome === "confirmed" || outcome === "failed") { storage.removeItem(claimAttemptStorageKey(source)); return { ok: true, value: outcome }; }
    if (outcome === "absent" && clock(options) > BigInt(attempt.preview.expires)) {
      const ledger = await horizon("/ledgers?order=desc&limit=1", options).catch(() => null);
      const body = ledger?.body;
      if (isRecord(body) && isRecord(body._embedded) && Array.isArray(body._embedded.records) && isRecord(body._embedded.records[0])) {
        const close = Date.parse(String(body._embedded.records[0].closed_at));
        if (Number.isFinite(close) && BigInt(Math.floor(close / 1000)) > BigInt(attempt.preview.expires) && await lookup(attempt, options) === "absent") {
          storage.removeItem(claimAttemptStorageKey(source)); return { ok: true, value: "expired" };
        }
      }
    }
    if (!submit || outcome !== "absent" || attempt.broadcastRequested) return { ok: true, value: "uncertain" };
    // The signed envelope's lower time bound is when this claim was prepared.
    const preparedAt = Number(matchingEnvelope(attempt.preview, attempt.signedXdr, true)?.timeBounds?.minTime);
    if (isSavedAttemptFromBeforeReset(storage, Number.isFinite(preparedAt) ? new Date(preparedAt * 1000).toISOString() : undefined)) return failed("This saved claim attempt is from before the reset and cannot be submitted on the new Testnet.");
    if (hasOtherTestnetAttempt(storage, source, claimAttemptStorageKey(source)) || !await confirmWallet() || clock(options) >= BigInt(attempt.preview.expires) || options.signal?.aborted) return failed("Existing payment, changed wallet or expired review. Nothing was submitted.");
    try {
      const check = await preflight(source, attempt.preview.balance, options, BigInt(attempt.preview.fee));
      if (BigInt(check.sequence) + BigInt(1) !== BigInt(attempt.preview.sequence) || !await confirmWallet() || clock(options) >= BigInt(attempt.preview.expires) || options.signal?.aborted || evaluateClaimCondition(attempt.preview.balance.condition, attempt.preview.balance.createdAt, clock(options)).state !== "can_claim_now") return failed("Claim condition, sequence or wallet changed. Nothing was submitted.");
    } catch (e) { return failed(e instanceof Error ? e.message : "Claim recheck failed."); }
    save(storage, { ...attempt, broadcastRequested: true });
    await horizon("/transactions", options, attempt.signedXdr).catch(() => null);
    const after = await lookup(attempt, options);
    if (after === "confirmed" || after === "failed") { storage.removeItem(claimAttemptStorageKey(source)); return { ok: true, value: after }; }
    return { ok: true, value: "uncertain" };
  });
}
