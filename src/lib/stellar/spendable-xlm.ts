const STROOPS_PER_XLM = BigInt(10_000_000);
const MAX_STROOPS = BigInt("9223372036854775807");
const AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/;

export interface SpendableXlm {
  totalStroops: bigint;
  sellingLiabilitiesStroops: bigint;
  minimumReserveStroops: bigint;
  spendableStroops: bigint;
}

function decimalStroops(value: unknown): bigint | null {
  if (typeof value !== "string" || !AMOUNT_PATTERN.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, "0"));
  return amount <= MAX_STROOPS ? amount : null;
}

function integer(value: unknown): bigint | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff ? BigInt(value) : null;
  }
  if (typeof value === "string" && /^(?:0|[1-9]\d{0,9})$/.test(value)) {
    const parsed = BigInt(value);
    return parsed <= BigInt(0xffff_ffff) ? parsed : null;
  }
  return null;
}

/** Exact, fail-closed account reserve calculation. All amounts are in stroops. */
export function calculateSpendableXlm(input: {
  balance: unknown;
  sellingLiabilities: unknown;
  subentryCount: unknown;
  numSponsoring: unknown;
  numSponsored: unknown;
  baseReserveInStroops: unknown;
}): SpendableXlm | null {
  const totalStroops = decimalStroops(input.balance);
  const sellingLiabilitiesStroops = decimalStroops(input.sellingLiabilities);
  const subentries = integer(input.subentryCount);
  const sponsoring = integer(input.numSponsoring);
  const sponsored = integer(input.numSponsored);
  const baseReserve = integer(input.baseReserveInStroops);
  if (totalStroops === null || sellingLiabilitiesStroops === null || subentries === null ||
      sponsoring === null || sponsored === null || baseReserve === null || baseReserve === BigInt(0)) return null;
  const reserveEntries = BigInt(2) + subentries + sponsoring - sponsored;
  if (reserveEntries < BigInt(0)) return null;
  const minimumReserveStroops = reserveEntries * baseReserve;
  const available = totalStroops - sellingLiabilitiesStroops - minimumReserveStroops;
  return {
    totalStroops,
    sellingLiabilitiesStroops,
    minimumReserveStroops,
    spendableStroops: available > BigInt(0) ? available : BigInt(0),
  };
}

export function formatStroopsAsXlm(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_XLM;
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function parseXlmToStroops(value: unknown): bigint | null {
  return decimalStroops(value);
}
