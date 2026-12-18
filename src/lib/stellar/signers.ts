import { StrKey } from "@stellar/stellar-sdk";
import { isValidStellarPublicKey } from "./address";

export const signerLimit =
  "This account needs more signatures than Feyo can collect. Feyo supports only the account’s own key.";
export const malformedSigners =
  "Could not verify the source account’s signer data.";

function byte(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 255
  );
}

function validKey(type: unknown, key: string) {
  try {
    switch (type) {
      case "ed25519_public_key":
        return isValidStellarPublicKey(key);
      case "sha256_hash":
        return StrKey.decodeSha256Hash(key).length === 32;
      case "preauth_tx":
        return StrKey.decodePreAuthTx(key).length === 32;
      case "ed25519_signed_payload":
        return StrKey.isValidSignedPayload(key);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

export function paymentSignerError(
  account: unknown,
  source: string,
): string | null {
  if (
    !account ||
    typeof account !== "object" ||
    !("thresholds" in account) ||
    !("signers" in account) ||
    !Array.isArray(account.signers)
  )
    return malformedSigners;
  const thresholds = account.thresholds;
  if (
    !thresholds ||
    typeof thresholds !== "object" ||
    !("med_threshold" in thresholds) ||
    !byte(thresholds.med_threshold)
  )
    return malformedSigners;

  const seen = new Set<string>();
  let own: number | undefined;
  for (const signer of account.signers) {
    if (
      !signer ||
      typeof signer.key !== "string" ||
      seen.has(signer.key) ||
      !validKey(signer.type, signer.key) ||
      !byte(signer.weight)
    )
      return malformedSigners;
    seen.add(signer.key);
    if (signer.type === "ed25519_public_key" && signer.key === source)
      own = signer.weight;
  }
  if (own === undefined) return malformedSigners;
  return own >= Math.max(1, thresholds.med_threshold) ? null : signerLimit;
}
