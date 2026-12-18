/**
 * Local, policy-gated handoff. Never imports wallet, transaction or signing code.
 * Request links are untrusted review hints, not authorization.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createTestnetPaymentRequest, paymentRequestFragment } from "../../src/lib/payments/request";
import { parsePaymentAmount } from "../../src/lib/payments/money";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";
import type { PaymentAsset } from "../../src/lib/payments/intent";

type Rule = { asset: PaymentAsset; maxAmount: string };
export type ProposalInput = { destination: string; amount: string; asset: PaymentAsset; note?: string };
type Policy = { allowedRecipients: string[]; limits: Rule[] };
type PolicyState = { policy: Policy; logPath: string } | null;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function assetKey(asset: PaymentAsset): string {
  return asset.type === "native" ? "native:XLM" : `issued:${asset.code}:${asset.issuer}`;
}
function parsePolicy(raw: unknown): Policy | null {
  if (!record(raw) || Object.keys(raw).sort().join(",") !== "allowedRecipients,limits" ||
      !Array.isArray(raw.allowedRecipients) || raw.allowedRecipients.length === 0 ||
      !Array.isArray(raw.limits) || raw.limits.length === 0) return null;
  if (!raw.allowedRecipients.every(isValidStellarPublicKey)) return null;
  const allowedRecipients: string[] = [...new Set(raw.allowedRecipients as string[])];
  const limits: Rule[] = [];
  for (const value of raw.limits) {
    if (!record(value) || Object.keys(value).sort().join(",") !== "asset,maxAmount" || !record(value.asset)) return null;
    const candidate = value.asset;
    const asset = candidate.type === "native" && candidate.code === "XLM" && Object.keys(candidate).length === 2
      ? { type: "native" as const, code: "XLM" as const }
      : candidate.type === "issued" && typeof candidate.code === "string" &&
        /^[a-zA-Z0-9]{1,12}$/.test(candidate.code) &&
        isValidStellarPublicKey(candidate.issuer) && Object.keys(candidate).length === 3
        ? { type: "issued" as const, code: candidate.code, issuer: candidate.issuer as string }
        : null;
    const amount = parsePaymentAmount(value.maxAmount);
    if (!asset || !amount.ok || limits.some((rule) => assetKey(rule.asset) === assetKey(asset))) return null;
    limits.push({ asset, maxAmount: amount.value.value });
  }
  return { allowedRecipients, limits };
}

/** Policy is loaded once at server startup; an absent or invalid file disables proposals. */
export function loadProposalPolicy(path?: string): PolicyState {
  if (!path) return null;
  try {
    const text = readFileSync(path, "utf8");
    if (text.length > 32_768) return null;
    const policy = parsePolicy(JSON.parse(text));
    return policy ? { policy, logPath: path + ".audit.jsonl" } : null;
  } catch {
    return null;
  }
}

const possibleSecret = /\bS[A-Z2-7]{55}\b/;
const allowedNote = /^[\x20-\x7e]{0,280}$/;
const canonicalSite = "https://feyo-silk.vercel.app";

/** One append-only record per proposal; never persist raw untrusted text or secrets. */
export function proposeTestnetPayment(input: ProposalInput, state: PolicyState) {
  if (!state) return { status: "disabled", reason: "A valid local proposal policy file is required." };
  let decision = "invalid_request";
  let result: { status: string; reason?: string; url?: string; summary?: string } = {
    status: "invalid_request",
    reason: "Enter a valid public recipient, exact decimal amount and asset.",
  };
  try {
    const { destination, amount, asset, note } = input;
    const checked = parsePaymentAmount(amount);
    const type = asset?.type === "native" ? "XLM" : asset?.type === "issued" ? { code: asset.code, issuer: asset.issuer } : null;
    const req = type ? createTestnetPaymentRequest(destination, amount, type) : null;
    if (typeof note !== "undefined" &&
        (typeof note !== "string" || !allowedNote.test(note) || possibleSecret.test(note))) {
      result = { status: "invalid_request", reason: "Note must be short plain text and contain no secret key." };
    } else if (!checked?.ok || !req?.ok) {
      result = { status: "invalid_request", reason: "Invalid amount, recipient or exact asset." };
    } else if (!state.policy.allowedRecipients.includes(destination)) {
      decision = "policy_rejected";
      result = { status: decision, reason: "Recipient is not allowed by local policy." };
    } else {
      const key = assetKey(asset);
      const rule = state.policy.limits.find((r) => assetKey(r.asset) === key);
      if (!rule) {
        decision = "policy_rejected";
        result = { status: decision, reason: "Asset is not allowed by local policy." };
      } else {
        const max = parsePaymentAmount(rule.maxAmount);
        if (!max.ok || checked.value.minorUnits > max.value.minorUnits) {
          decision = "policy_rejected";
          result = { status: decision, reason: "Amount exceeds the local per-asset limit." };
        } else {
          decision = "proposed";
          const url = canonicalSite + "/app/requests?source=agent" + paymentRequestFragment(req.request);
          result = {
            status: decision, url,
            summary: `AI agent proposed a Testnet request: ${checked.value.value} ${key} to ${destination}.` +
              (note ? ` Untrusted note: ${note}` : "") +
              " A person must independently inspect and approve this request in their wallet. Nothing has been signed or sent.",
          };
        }
      }
    }
  } catch {
    decision = "invalid_request";
    result = { status: decision, reason: "Could not validate proposal." };
  }
  // A failed audit write makes the tool fail closed; never return a usable link.
  try {
    appendFileSync(state.logPath, JSON.stringify({
      at: new Date().toISOString(), decision,
      ...(decision === "proposed" ? { destination: input.destination, amount: input.amount,
        asset: assetKey(input.asset) } : {}),
    }) + "\n", { encoding: "utf8", flag: "a" });
  } catch {
    return { status: "unavailable", reason: "Could not append the required local audit record." };
  }
  return result;
}

/** Audit a malformed proposal without ever recording unvalidated input. */
export function auditInvalidProposal(state: ReturnType<typeof loadProposalPolicy>) {
  if (!state) return { status: "disabled", reason: "A valid local proposal policy file is required." };
  try {
    appendFileSync(state.logPath, JSON.stringify({
      at: new Date().toISOString(), decision: "invalid_request",
    }) + "\n", { encoding: "utf8", flag: "a" });
    return { status: "invalid_request", reason: "Proposal fields are invalid or unsupported." };
  } catch {
    return { status: "unavailable", reason: "Could not append the required local audit record." };
  }
}
