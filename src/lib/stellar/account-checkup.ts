import type { Result } from "../result";

/**
 * Read-only safety checkup of one Testnet account from its Horizon account record.
 *
 * It is advice, not a verdict: it lists what was checked and what was found, and never says an
 * account is "secure". Suggested actions are text only; nothing here signs or submits anything.
 * Data entry names and the home domain are plain text and are never opened.
 */

export type FindingLevel = "info" | "warning" | "critical";

export interface CheckupFinding {
  id: string;
  level: FindingLevel;
  title: string;
  detail: string;
  /** What the account owner could do next (text only). */
  action: string;
}

export interface CheckupReport {
  accountId: string;
  findings: CheckupFinding[];
  /** Names of the checks that ran on well-formed data. */
  checked: string[];
  /** Names of the checks skipped because their data was malformed. */
  malformed: string[];
}

export interface CheckupError {
  code: "malformed_account";
  message: string;
}

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => typeof value === "object" && value !== null && !Array.isArray(value);
const isByte = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255;
const plain = (value: string, max = 64) => (value.length > max ? value.slice(0, max) + "…" : value);
const STROOPS = BigInt(10_000_000);
const HALF_XLM = BigInt(5_000_000);

function toStroops(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+)\.(\d{7})$/.exec(value);
  return match ? BigInt(match[1]) * STROOPS + BigInt(match[2]) : null;
}

export function checkupAccount(payload: unknown, accountId: string): Result<CheckupReport, CheckupError> {
  if (!isRecord(payload) || payload.account_id !== accountId) {
    return { ok: false, error: { code: "malformed_account", message: "Testnet Horizon returned an account record that does not match this account." } };
  }
  const findings: CheckupFinding[] = [];
  const checked: string[] = [];
  const malformed: string[] = [];
  const add = (finding: CheckupFinding) => findings.push(finding);
  const run = (name: string, check: () => boolean) => {
    let ok = false;
    try { ok = check(); } catch { ok = false; }
    (ok ? checked : malformed).push(name);
  };

  let low = 0, med = 0, high = 0;
  let thresholdsOk = false;
  run("thresholds", () => {
    const t = payload.thresholds;
    if (!isRecord(t) || !isByte(t.low_threshold) || !isByte(t.med_threshold) || !isByte(t.high_threshold)) return false;
    [low, med, high] = [t.low_threshold, t.med_threshold, t.high_threshold];
    thresholdsOk = true;
    add({ id: "thresholds", level: "info", title: `Thresholds: low ${low}, medium ${med}, high ${high}`, detail: "Signatures must add up to at least these weights for each kind of operation. Payments use the medium threshold.", action: "Check that these values are the ones you set." });
    return true;
  });

  run("signers", () => {
    if (!Array.isArray(payload.signers)) return false;
    let total = 0;
    let master: number | null = null;
    const extras: Array<{ key: string; weight: number; type: string }> = [];
    for (const signer of payload.signers) {
      if (!isRecord(signer) || typeof signer.key !== "string" || typeof signer.type !== "string" || !isByte(signer.weight)) return false;
      total += signer.weight;
      if (signer.key === accountId) master = signer.weight;
      else extras.push({ key: signer.key, weight: signer.weight, type: signer.type });
    }
    if (master === null) return false;
    if (master === 0) add({ id: "master-disabled", level: "critical", title: "The account's own key is disabled", detail: "Its weight is 0, so it cannot sign on its own.", action: "Make sure another signer you control can still sign, or restore the key's weight." });
    else if (thresholdsOk && master < med) add({ id: "master-weak", level: "warning", title: "The account's own key cannot sign payments alone", detail: `Its weight is ${master} but payments need ${med}.`, action: "Confirm this was intended." });
    for (const extra of extras) {
      const alone = thresholdsOk && extra.weight >= med && extra.weight > 0;
      add({
        id: `signer-${extra.key}`,
        level: extra.type !== "ed25519_public_key" ? "warning" : alone ? "critical" : "warning",
        title: "Extra signer",
        detail: `${plain(extra.key, 56)} (${extra.type}) has weight ${extra.weight}${alone ? ", enough to approve payments by itself" : ""}.`,
        action: "If you did not add this signer, treat the account as compromised and stop using it.",
      });
    }
    if (thresholdsOk) {
      if (high > total || med > total) add({ id: "thresholds-unreachable", level: "critical", title: "Thresholds are higher than the total signer weight", detail: `Total weight is ${total}; medium is ${med} and high is ${high}. Some operations may be impossible.`, action: "Review the thresholds with someone who understands Stellar signers." });
      else if (low > total) add({ id: "thresholds-low-unreachable", level: "warning", title: "The low threshold is higher than the total signer weight", detail: `Total weight is ${total}; low is ${low}.`, action: "Review the thresholds." });
    }
    return true;
  });

  run("flags", () => {
    const f = payload.flags;
    if (!isRecord(f) || ["auth_required", "auth_revocable", "auth_immutable", "auth_clawback_enabled"].some((k) => typeof f[k] !== "boolean")) return false;
    if (f.auth_clawback_enabled) add({ id: "flag-clawback", level: "warning", title: "Clawback is enabled", detail: "The issuer of assets from this account can take them back.", action: "Make sure this is intended." });
    if (f.auth_required) add({ id: "flag-auth-required", level: "info", title: "Authorization required", detail: "Holders need approval before holding this account's assets.", action: "None, for information." });
    if (f.auth_revocable) add({ id: "flag-auth-revocable", level: "info", title: "Authorization revocable", detail: "Approval for holders can be withdrawn.", action: "None, for information." });
    if (f.auth_immutable) add({ id: "flag-immutable", level: "info", title: "Flags are immutable", detail: "The account's authorization flags can never change.", action: "None, for information." });
    return true;
  });

  run("home_domain", () => {
    if (payload.home_domain === undefined) return true;
    if (typeof payload.home_domain !== "string") return false;
    add({ id: "home-domain", level: "info", title: "Home domain is set", detail: `Shown as text only and not opened: ${plain(payload.home_domain, 128)}`, action: "Check it is a domain you control." });
    return true;
  });

  run("sponsorships", () => {
    const sponsoring = payload.num_sponsoring ?? 0;
    const sponsored = payload.num_sponsored ?? 0;
    if (typeof sponsoring !== "number" || typeof sponsored !== "number") return false;
    if (sponsoring > 0) add({ id: "sponsoring", level: "info", title: "This account sponsors reserves", detail: `It sponsors ${sponsoring} ledger entries for others.`, action: "Review who depends on this account." });
    if (sponsored > 0) add({ id: "sponsored", level: "info", title: "Reserves of this account are sponsored", detail: `${sponsored} entries are sponsored by another account.`, action: "Check the sponsor is someone you trust." });
    return true;
  });

  run("data_entries", () => {
    if (payload.data === undefined) return true;
    if (!isRecord(payload.data)) return false;
    const names = Object.keys(payload.data);
    if (names.length > 0) add({ id: "data-entries", level: names.length > 10 ? "warning" : "info", title: `${names.length} data ${names.length === 1 ? "entry" : "entries"}`, detail: `Names, shown as text: ${names.slice(0, 5).map((n) => plain(n)).join(", ")}${names.length > 5 ? ", …" : ""}`, action: "Entries you did not create may be spam; each one raises the reserve." });
    return true;
  });

  run("trustlines_and_reserve", () => {
    if (!Array.isArray(payload.balances)) return false;
    let zero = 0;
    let native: bigint | null = null;
    for (const balance of payload.balances) {
      if (!isRecord(balance) || typeof balance.asset_type !== "string") return false;
      const amount = toStroops(balance.balance);
      if (amount === null) return false;
      if (balance.asset_type === "native") native = amount;
      else if (amount === BigInt(0)) zero += 1;
    }
    if (zero > 0) add({ id: "zero-trustlines", level: zero >= 10 ? "warning" : "info", title: `${zero} trustline${zero === 1 ? "" : "s"} with a zero balance`, detail: "Unused trustlines still lock reserve and may come from spam.", action: "Remove the ones you do not need, using a wallet." });
    const subentries = payload.subentry_count;
    const sponsoring = payload.num_sponsoring ?? 0;
    const sponsored = payload.num_sponsored ?? 0;
    if (native !== null && typeof subentries === "number" && typeof sponsoring === "number" && typeof sponsored === "number") {
      const reserve = BigInt(2 + subentries + sponsoring - sponsored) * HALF_XLM;
      const free = native - reserve;
      if (free < BigInt(0)) add({ id: "reserve-low", level: "critical", title: "The balance is below the reserve", detail: "The account cannot spend native XLM.", action: "Add test XLM before doing anything else." });
      else if (free < STROOPS) add({ id: "reserve-tight", level: "warning", title: "Less than 1 XLM above the reserve", detail: "Fees may soon fail.", action: "Add test XLM." });
    }
    return true;
  });

  return { ok: true, value: { accountId, findings, checked, malformed } };
}
