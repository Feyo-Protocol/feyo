import {
  isValidStellarDestinationAddress,
  isValidStellarPublicKey,
} from "../stellar/address";
import {
  createTestnetPaymentRequest,
  paymentRequestFragment,
  type RequestIssuedAsset,
} from "./request";

export type PayMeAsset = "XLM" | RequestIssuedAsset;

export interface PayMeProfile {
  readonly version: 1;
  readonly network: "testnet";
  readonly displayName: string;
  readonly address: string;
  readonly assets: readonly PayMeAsset[];
  readonly note?: string;
}

export type PayMeProfileResult =
  | { readonly ok: true; readonly profile: PayMeProfile }
  | { readonly ok: false; readonly message: string };

export const MAX_PROFILE_FRAGMENT_LENGTH = 2048;
export const MAX_PROFILE_DISPLAY_NAME_LENGTH = 80;
export const MAX_PROFILE_NOTE_LENGTH = 160;
export const MAX_PROFILE_ASSETS = 10;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;
const STELLAR_SECRET_PATTERN = /(?:^|[^A-Z2-7])S[A-Z2-7]{55}(?:$|[^A-Z2-7])/i;
const RECOVERY_PHRASE_WORD_COUNTS = new Set([12, 15, 18, 21, 24]);

function looksLikeSecret(value: string): boolean {
  if (STELLAR_SECRET_PATTERN.test(value)) return true;
  const words = value.trim().split(/\s+/);
  return (
    RECOVERY_PHRASE_WORD_COUNTS.has(words.length) &&
    words.every((w) => /^[a-z]{3,8}$/i.test(w))
  );
}

export function isIssuedPayMeAsset(asset: PayMeAsset): asset is RequestIssuedAsset {
  return typeof asset === "object";
}

export function payMeAssetKey(asset: PayMeAsset): string {
  return asset === "XLM" ? "native:XLM" : `issued:${asset.code}:${asset.issuer}`;
}

function validateText(
  value: unknown,
  label: string,
  maxLength: number,
  required: boolean,
): { ok: true; value: string } | { ok: false; message: string } {
  if (value === undefined || value === "") {
    if (required) return { ok: false, message: `Enter a ${label}.` };
    return { ok: true, value: "" };
  }
  if (typeof value !== "string") {
    return { ok: false, message: `${label} must be plain text.` };
  }
  const trimmed = value.trim();
  if (required && trimmed.length === 0) {
    return { ok: false, message: `Enter a ${label}.` };
  }
  if ([...trimmed].length > maxLength) {
    return {
      ok: false,
      message: `${label} must be ${maxLength} characters or fewer.`,
    };
  }
  if (CONTROL_CHARS.test(trimmed)) {
    return {
      ok: false,
      message: `${label} contains unsupported control characters.`,
    };
  }
  if (looksLikeSecret(trimmed)) {
    return {
      ok: false,
      message: `${label} looks like a secret key or recovery phrase and was refused.`,
    };
  }
  return { ok: true, value: trimmed };
}

function validateAssets(
  assetsInput: unknown,
): { ok: true; assets: readonly PayMeAsset[] } | { ok: false; message: string } {
  if (!Array.isArray(assetsInput) || assetsInput.length === 0) {
    return { ok: false, message: "Choose at least one accepted asset (XLM or an issued asset)." };
  }
  if (assetsInput.length > MAX_PROFILE_ASSETS) {
    return {
      ok: false,
      message: `A profile link can list at most ${MAX_PROFILE_ASSETS} accepted assets.`,
    };
  }
  const validated: PayMeAsset[] = [];
  const seen = new Set<string>();
  for (const item of assetsInput) {
    if (item === "XLM") {
      if (seen.has("native:XLM")) {
        return { ok: false, message: "Duplicate XLM entry in accepted assets." };
      }
      seen.add("native:XLM");
      validated.push("XLM");
      continue;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { ok: false, message: "Each accepted asset must be XLM or an exact code and issuer." };
    }
    const keys = Object.keys(item).sort();
    if (keys.join(",") !== "code,issuer") {
      return { ok: false, message: "Each issued asset must have only a code and full issuer." };
    }
    const { code, issuer } = item as Record<string, unknown>;
    if (typeof code !== "string" || !ASSET_CODE.test(code)) {
      return { ok: false, message: "Asset codes must be 1 to 12 letters or digits." };
    }
    if (code.toUpperCase() === "XLM") {
      return { ok: false, message: "XLM is the native asset; choose XLM instead of an issued asset." };
    }
    if (!isValidStellarPublicKey(issuer)) {
      return { ok: false, message: `Issued asset ${code} must include a full valid G-address issuer.` };
    }
    const key = `issued:${code}:${issuer}`;
    if (seen.has(key)) {
      return { ok: false, message: `Duplicate issued asset ${code} from the same issuer.` };
    }
    seen.add(key);
    validated.push(Object.freeze({ code, issuer }));
  }
  return { ok: true, assets: Object.freeze(validated) };
}

export function createPayMeProfile(input: {
  displayName: unknown;
  address: unknown;
  assets: unknown;
  note?: unknown;
}): PayMeProfileResult {
  const name = validateText(input.displayName, "display name", MAX_PROFILE_DISPLAY_NAME_LENGTH, true);
  if (!name.ok) return name;

  if (typeof input.address !== "string" || !isValidStellarDestinationAddress(input.address.trim())) {
    return {
      ok: false,
      message: "Enter a valid Stellar Testnet G-address or muxed M-address.",
    };
  }
  const address = input.address.trim();

  const assets = validateAssets(input.assets);
  if (!assets.ok) return assets;

  const note = validateText(input.note, "note", MAX_PROFILE_NOTE_LENGTH, false);
  if (!note.ok) return note;

  return {
    ok: true,
    profile: Object.freeze({
      version: 1 as const,
      network: "testnet" as const,
      displayName: name.value,
      address,
      assets: assets.assets,
      ...(note.value ? { note: note.value } : {}),
    }),
  };
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Encodes a Pay Me profile strictly into a URL `#...` fragment with a SHA-256 integrity checksum.
 * Kept after `#` so profile details are never sent to the server.
 * The checksum detects accidental changes or truncation; it does not authenticate the display name.
 */
export async function payMeProfileFragment(profile: PayMeProfile): Promise<string> {
  const checked = createPayMeProfile({
    displayName: profile.displayName,
    address: profile.address,
    assets: profile.assets,
    note: profile.note,
  });
  if (!checked.ok || profile.version !== 1 || profile.network !== "testnet") {
    throw new Error(checked.ok ? "Invalid Testnet profile." : checked.message);
  }
  const encoded = encodeURIComponent(JSON.stringify(checked.profile));
  const checksum = await sha256Hex(encoded);
  const fragment = `#profile=${encoded}&checksum=${checksum}`;
  if (fragment.length > MAX_PROFILE_FRAGMENT_LENGTH) {
    throw new Error(
      `Profile link is too large (${fragment.length} characters; maximum is ${MAX_PROFILE_FRAGMENT_LENGTH}). Shorten the note or list fewer assets.`,
    );
  }
  return fragment;
}

/**
 * Parses an untrusted `#profile=...&checksum=...` fragment.
 * Rejects oversized, changed, damaged, extra-field, or malformed links with clear error messages.
 */
export async function parsePayMeProfileFragment(
  fragment: string,
): Promise<PayMeProfileResult> {
  if (typeof fragment !== "string" || !fragment.startsWith("#")) {
    return { ok: false, message: "This profile link is missing its fragment data." };
  }
  if (fragment.length > MAX_PROFILE_FRAGMENT_LENGTH) {
    return {
      ok: false,
      message: `This profile link is too large (maximum ${MAX_PROFILE_FRAGMENT_LENGTH} characters) and cannot be opened.`,
    };
  }
  const match = /^#profile=([^&]+)&checksum=([a-f0-9]{64})$/.exec(fragment);
  if (!match) {
    return {
      ok: false,
      message: "This profile link is damaged or unsupported. Ask the owner for a new Testnet profile link.",
    };
  }
  const [, encoded, checksum] = match;
  if ((await sha256Hex(encoded)) !== checksum) {
    return {
      ok: false,
      message: "This profile link was changed or damaged. Ask the owner for a fresh Testnet profile link.",
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(decodeURIComponent(encoded));
  } catch {
    return {
      ok: false,
      message: "This profile link could not be decoded and appears damaged.",
    };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, message: "This profile link contains invalid details." };
  }
  const record = raw as Record<string, unknown>;
  const allowedKeys = new Set(["version", "network", "displayName", "address", "assets", "note"]);
  if (
    Object.keys(record).some((key) => !allowedKeys.has(key)) ||
    record.version !== 1 ||
    record.network !== "testnet"
  ) {
    return {
      ok: false,
      message: "This profile link is not a valid Stellar Testnet profile.",
    };
  }
  return createPayMeProfile({
    displayName: record.displayName,
    address: record.address,
    assets: record.assets,
    note: record.note,
  });
}

/**
 * Builds the normal `/app/requests#...` review URL for a chosen asset and amount from a profile.
 * Reuses `createTestnetPaymentRequest` and `paymentRequestFragment` without changing old request links.
 */
export function payMePaymentPath(
  profile: PayMeProfile,
  selectedAssetKey: string,
  amount: string,
): { ok: true; href: string } | { ok: false; message: string } {
  const asset = profile.assets.find((item) => payMeAssetKey(item) === selectedAssetKey);
  if (!asset) {
    return { ok: false, message: "Choose one of the assets accepted by this profile." };
  }
  const request = createTestnetPaymentRequest(profile.address, amount, asset);
  if (!request.ok) return { ok: false, message: request.message };
  return {
    ok: true,
    href: `/app/requests${paymentRequestFragment(request.request)}`,
  };
}
