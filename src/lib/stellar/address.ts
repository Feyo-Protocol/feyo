import { StrKey } from "@stellar/stellar-sdk";

/** Canonical Ed25519 public key: `G` followed by 55 base32 characters. */
const ED25519_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;

/**
 * Validates a Stellar Ed25519 public key (`G...`).
 *
 * Secret keys (`S...`), muxed addresses (`M...`), contract addresses (`C...`)
 * and malformed strings are rejected. This helper is server-safe and never
 * performs a network request.
 */
export function isValidStellarPublicKey(address: unknown): address is string {
  if (typeof address !== "string" || !ED25519_PUBLIC_KEY_PATTERN.test(address)) {
    return false;
  }
  try {
    return StrKey.isValidEd25519PublicKey(address);
  } catch {
    return false;
  }
}

export interface ParsedStellarDestination {
  /** Original recipient string, retained for transaction review and verification. */
  address: string;
  /** On-ledger account that must be used for Horizon account lookups. */
  baseAddress: string;
  /** Canonical unsigned 64-bit muxed ID; absent for a plain G-address. */
  muxedId?: string;
}

/**
 * Parses a payment destination without treating an M-address as an on-ledger
 * account. Sources, issuers and account lookups must continue to use G-addresses.
 */
export function parseStellarDestination(address: unknown): ParsedStellarDestination | null {
  if (isValidStellarPublicKey(address)) return { address, baseAddress: address };
  if (typeof address !== "string") return null;
  try {
    if (!StrKey.isValidMed25519PublicKey(address)) return null;
    // SEP-23 encodes the 32-byte Ed25519 key followed by the uint64 muxed ID.
    const raw = StrKey.decodeMed25519PublicKey(address);
    if (raw.length !== 40) return null;
    let id = BigInt(0);
    for (const byte of raw.slice(32)) id = (id << BigInt(8)) | BigInt(byte);
    const baseAddress = StrKey.encodeEd25519PublicKey(raw.slice(0, 32));
    if (!isValidStellarPublicKey(baseAddress)) return null;
    return { address, baseAddress, muxedId: id.toString() };
  } catch {
    return null;
  }
}

export function isValidStellarDestinationAddress(address: unknown): address is string {
  return parseStellarDestination(address) !== null;
}

/** Contract destinations are supported only by the dedicated SAC flow. */
export function isContractDestination(value: unknown): value is string {
  return typeof value === "string" && /^C[A-Z2-7]{55}$/.test(value) && StrKey.isValidContract(value);
}
