import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";
import { decodeUnsignedTestnetPaymentXdr, MAX_PREVIEW_FEE_STROOPS } from "./payment-preview";

export const MAX_COSIGN_VALIDITY_SECONDS = BigInt(86_400);
type Signer = { key: string; weight: number };
type Policy = { source: string; sequence: string; threshold: number; signers: Signer[] };
const byte = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255;
const record = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o);

/** Only current Ed25519 signers are usable by this wallet collection flow. */
export function readCosignPolicy(account: unknown, source: string): Policy {
  if (!isValidStellarPublicKey(source) || !record(account) || account.account_id !== source ||
      typeof account.sequence !== "string" || !/^\d{1,19}$/.test(account.sequence) ||
      !record(account.thresholds) || !byte(account.thresholds.med_threshold) || !Array.isArray(account.signers)) {
    throw Error("Invalid account signer data");
  }
  const seen = new Set<string>();
  const signers: Signer[] = [];
  for (const item of account.signers) {
    if (!record(item) || item.type !== "ed25519_public_key" || !isValidStellarPublicKey(item.key) ||
        !byte(item.weight) || seen.has(item.key)) throw Error("Unsupported or malformed signer policy");
    seen.add(item.key); signers.push({ key: item.key, weight: item.weight });
  }
  if (!seen.has(source) || signers.length > 21) throw Error("Invalid source signer");
  return { source, sequence: account.sequence, threshold: Math.max(1, account.thresholds.med_threshold), signers };
}

/** Signing packages are untrusted: derive the display from the actual XDR. */
export function inspectCosignPackage(unsignedXdr: string, now: bigint) {
  if (unsignedXdr.length > 20_000) throw Error("Oversized transaction");
  const decoded = decodeUnsignedTestnetPaymentXdr(unsignedXdr);
  if (!decoded.ok) throw Error("Expected an unsigned classic payment");
  const tx = decoded.value;
  if (BigInt(tx.minTime) > now || BigInt(tx.maxTime) <= now ||
      BigInt(tx.maxTime) - BigInt(tx.minTime) > MAX_COSIGN_VALIDITY_SECONDS ||
      BigInt(tx.feeStroops) < BigInt(100) || BigInt(tx.feeStroops) > MAX_PREVIEW_FEE_STROOPS) throw Error("Invalid validity or fee");
  return tx;
}

/** Does not broadcast. Caller must obtain fresh account data and use the durable submission boundary. */
export function combineCosignatures(unsignedXdr: string, signedCopies: readonly string[], account: unknown, now: bigint) {
  const summary = inspectCosignPackage(unsignedXdr, now);
  const policy = readCosignPolicy(account, summary.source);
  if (signedCopies.length > 20) throw Error("Too many signature packages");
  if (BigInt(summary.sequence) !== BigInt(policy.sequence) + BigInt(1)) throw Error("Source sequence changed");
  const tx = TransactionBuilder.fromXDR(unsignedXdr, STELLAR_TESTNET_PASSPHRASE);
  if (!(tx instanceof Transaction)) throw Error("Invalid envelope");
  const hash = tx.hash();
  const found = new Map<string, typeof tx.signatures[number]>();
  for (const copy of signedCopies) {
    if (copy.length > 20_000) throw Error("Oversized signature package");
    const candidate = TransactionBuilder.fromXDR(copy, STELLAR_TESTNET_PASSPHRASE);
    if (!(candidate instanceof Transaction) || !candidate.hash().every((byte, i) => byte === hash[i]) || !candidate.signatures.length) throw Error("Signature package belongs to another transaction");
    for (const signature of candidate.signatures) {
      const matches = policy.signers.filter(signer => {
        const key = Keypair.fromPublicKey(signer.key);
        return signer.weight > 0 && key.signatureHint().every((byte, i) => byte === signature.hint.toBytes()[i]) && key.verify(hash, signature.signature);
      });
      if (matches.length !== 1 || found.has(matches[0].key)) throw Error("Invalid, unknown or duplicate signature");
      found.set(matches[0].key, signature);
    }
  }
  if (found.size > 20) throw Error("Too many signatures");
  let weight = 0;
  const signedBy = [...found.keys()].sort();
  for (const key of signedBy) {
    tx.signatures.push(found.get(key)!);
    weight += policy.signers.find(s => s.key === key)!.weight;
  }
  return { summary, signedBy, weight, threshold: policy.threshold, ready: weight >= policy.threshold, signedXdr: tx.toXDR() };
}
