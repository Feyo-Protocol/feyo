import { FeeBumpTransaction, StrKey, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";
import { ACCOUNT_RPC_URL } from "./rpc-accounts";
import type { StatementEntry, StatementUnknownEffect } from "./statement";
import { limitedJson } from "../async/bounded";

type Row = Record<string, unknown>;
const HEX = /^[0-9a-f]{64}$/;
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const acct = (key: xdr.PublicKey) => StrKey.encodeEd25519PublicKey(key.value.toBytes());

/** Read exact removed pool-share trustlines, not the issuer's aggregate pool reserve effect.
 * The state-before-removal and the removed key must refer to the same trustor and pool. */
export function revokedPoolShares(changes: readonly xdr.LedgerEntryChange[], trustor: string) {
  const prior = new Map<string, bigint>();
  const removed = new Map<string, bigint>();
  for (const change of changes) {
    if (change.type === "ledgerEntryState" || change.type === "ledgerEntryUpdated" || change.type === "ledgerEntryCreated" || change.type === "ledgerEntryRestored") {
      const data = change.value.data;
      if (data.type !== "trustline" || data.value.asset.type !== "assetTypePoolShare" || acct(data.value.accountId) !== trustor) continue;
      const pool = hex(data.value.asset.value.toBytes());
      const balance = BigInt(data.value.balance.toString());
      if (balance < BigInt(0) || removed.has(pool)) throw Error("Invalid pool-share change order");
      if (change.type === "ledgerEntryState" && !prior.has(pool)) prior.set(pool, balance);
      else if (change.type === "ledgerEntryCreated" || change.type === "ledgerEntryRestored") throw Error("Unexpected pool trustline creation or restore during revocation");
    } else if (change.type === "ledgerEntryRemoved") {
      const key = change.value;
      if (key.type !== "trustline" || key.value.asset.type !== "assetTypePoolShare" || acct(key.value.accountId) !== trustor) continue;
      const pool = hex(key.value.asset.value.toBytes());
      const amount = prior.get(pool);
      if (amount === undefined || removed.has(pool)) throw Error("Pool revocation has no unique preceding trustline balance");
      removed.set(pool, amount);
      prior.delete(pool);
    }
  }
  return removed;
}

function decodeTransaction(envelope: string, hash: string) {
  const tx = TransactionBuilder.fromXDR(envelope, STELLAR_TESTNET_PASSPHRASE);
  if (hex(tx.hash()) !== hash) throw Error("Transaction envelope hash mismatch");
  return tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
}

function changesFor(meta: xdr.TransactionMeta, index: number, count: number) {
  const ops = meta.type === "operations" ? meta.value : meta.value.operations;
  if (ops.length !== count || !ops[index]) throw Error("Incomplete operation metadata");
  return ops[index].changes;
}

/** Account transactions include authorization-operation participants. Inspect exact
 * operations even when Horizon publishes pool_revoked only against the issuer. */
export async function readStatementRevocations(transactions: Row[], source: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const entries: StatementEntry[] = [], unknownEffects: StatementUnknownEffect[] = [];
  const understood = new Set<string>();
  for (const row of transactions) {
    if (signal.aborted) throw Error("Statement cancelled");
    if (row.successful !== true) continue;
    const hash = String(row.hash);
    try {
      if (typeof row.envelope_xdr !== "string" || !HEX.test(hash) || typeof row.created_at !== "string" ||
          typeof row.paging_token !== "string" || !/^[1-9][0-9]{0,19}$/.test(row.paging_token) ||
          typeof row.ledger !== "number" || !Number.isSafeInteger(row.ledger) || row.ledger < 1 ||
          (BigInt(row.paging_token) >> BigInt(32)) !== BigInt(row.ledger) ||
          (BigInt(row.paging_token) & BigInt(4095)) !== BigInt(0)) throw Error("Invalid revocation transaction identity");
      const tx = decodeTransaction(row.envelope_xdr, hash);
      const candidates = tx.operations.flatMap((op, index) => {
        if (op.type !== "allowTrust" && op.type !== "setTrustLineFlags") return [];
        // Authorizations that preserve full/maintain-liabilities access do not revoke shares.
        if (op.type === "allowTrust" && op.authorize !== 0) return [];
        if (op.type === "setTrustLineFlags" && (op.flags.authorized === true || op.flags.authorizedToMaintainLiabilities === true || (op.flags.authorized !== false && op.flags.authorizedToMaintainLiabilities !== false))) return [];
        return [{ op, index, id: (BigInt(String(row.paging_token)) + BigInt(index + 1)).toString() }];
      });
      if (!candidates.length) continue;
      const affected = candidates.filter(c => c.op.trustor === source);
      // An issuer's own effect is understood as not an account movement, provided
      // the exact transaction identifies another trustor. Do not charge the issuer.
      for (const c of candidates) if (c.op.trustor !== source) understood.add(c.id);
      if (!affected.length) continue;
      const response = await fetchImpl(ACCOUNT_RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", redirect: "error", signal,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: { hash } }) });
      if (!response.ok) throw Error("Revocation metadata unavailable");
      const raw = await limitedJson(response, signal, 4_000_000) as { jsonrpc?: string; id?: number; result?: Row; error?: unknown };
      const result = raw.result;
      if (raw.jsonrpc !== "2.0" || raw.id !== 1 || raw.error || !result || result.status !== "SUCCESS" ||
          result.ledger !== row.ledger || (result.txHash !== undefined && result.txHash !== hash) ||
          typeof result.envelopeXdr !== "string" || typeof result.resultMetaXdr !== "string")
        throw Error("Exact successful RPC transaction metadata unavailable");
      decodeTransaction(result.envelopeXdr, hash);
      const meta = xdr.TransactionMeta.fromXDR(result.resultMetaXdr, "base64");
      for (const c of affected) {
        const pools = revokedPoolShares(changesFor(meta, c.index, tx.operations.length), source);
        for (const [poolId, shares] of pools) entries.push({ id: c.id + ":revoked:" + poolId, createdAt: row.created_at,
          operation: "liquidity_pool_revoked", asset: { type: "pool", code: "Pool shares", poolId }, deltaStroops: -shares,
          details: "Removed affected trustor pool-share trustline; revoked reserves are claimable, not an account credit." });
        understood.add(c.id);
      }
    } catch (e) {
      unknownEffects.push({ id: hash, type: "liquidity_pool_revoked", reason: e instanceof Error ? e.message : "Missing revocation evidence" });
    }
  }
  return { entries, unknownEffects, understood };
}
