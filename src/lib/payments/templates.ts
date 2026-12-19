import type { Result } from "../result";
import { isValidStellarDestinationAddress, isValidStellarPublicKey } from "../stellar/address";
import { lookalikes, validLabel, type Contact } from "./contacts";
import { parsePaymentAmount } from "./money";

/**
 * Saved payment templates: a name, a recipient, an exact amount and an exact asset.
 *
 * A template only fills in the payment form. Using one never creates a draft, signs or sends
 * anything: the user still goes through every normal check. Damaged storage reads as an empty
 * list, so it can never block a payment.
 */

export type TemplateAsset = { type: "native" } | { type: "issued"; code: string; issuer: string };

export interface PaymentTemplate {
  name: string;
  recipient: string;
  /** Canonical decimal text, never a number. */
  amount: string;
  asset: TemplateAsset;
}

export const templateKey = "feyo.testnet.templates.v1";
export const templateLimit = 25;
const MAX_STORED_LENGTH = 40_000;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

export interface TemplateError {
  message: string;
}

function checkAsset(asset: unknown): asset is TemplateAsset {
  if (typeof asset !== "object" || asset === null) return false;
  const value = asset as Record<string, unknown>;
  if (value.type === "native") return Object.keys(value).length === 1;
  return value.type === "issued" && Object.keys(value).length === 3 && typeof value.code === "string" && ASSET_CODE.test(value.code) && value.code.toUpperCase() !== "XLM" && isValidStellarPublicKey(value.issuer);
}

/** Validates a template and returns it with the amount in canonical form. */
export function checkTemplate(input: unknown): Result<PaymentTemplate, TemplateError> {
  const fail = (message: string): Result<PaymentTemplate, TemplateError> => ({ ok: false, error: { message } });
  if (typeof input !== "object" || input === null) return fail("The template is not valid.");
  const { name, recipient, amount, asset } = input as Record<string, unknown>;
  if (!validLabel(name) || name.length === 0) return fail("Enter a template name of up to 48 plain characters.");
  if (!isValidStellarDestinationAddress(recipient)) return fail("Enter a valid recipient address.");
  const parsed = parsePaymentAmount(amount);
  if (!parsed.ok) return fail(parsed.error.message);
  if (!checkAsset(asset)) return fail("Choose XLM or an issued asset with its full issuer address.");
  return { ok: true, value: { name, recipient, amount: parsed.value.value, asset: asset.type === "native" ? { type: "native" } : { type: "issued", code: asset.code, issuer: asset.issuer } } };
}

export function validTemplates(list: unknown): list is PaymentTemplate[] {
  if (!Array.isArray(list) || list.length > templateLimit) return false;
  const names = new Set<string>();
  for (const entry of list) {
    const checked = checkTemplate(entry);
    if (!checked.ok || JSON.stringify(checked.value) !== JSON.stringify(entry) || names.has(checked.value.name)) return false;
    names.add(checked.value.name);
  }
  return true;
}

export function parseTemplates(raw: string | null): PaymentTemplate[] {
  if (!raw || raw.length > MAX_STORED_LENGTH) return [];
  try {
    const data = JSON.parse(raw);
    return data?.version === 1 && validTemplates(data.templates) ? data.templates : [];
  } catch {
    return [];
  }
}

export const serializeTemplates = (templates: readonly PaymentTemplate[]): string => JSON.stringify({ version: 1, templates });

export function addTemplate(list: readonly PaymentTemplate[], input: unknown): Result<PaymentTemplate[], TemplateError> {
  const checked = checkTemplate(input);
  if (!checked.ok) return checked;
  if (list.length >= templateLimit) return { ok: false, error: { message: `You can save up to ${templateLimit} templates.` } };
  if (list.some((entry) => entry.name === checked.value.name)) return { ok: false, error: { message: "A template with this name already exists." } };
  return { ok: true, value: [...list, checked.value] };
}

export function renameTemplate(list: readonly PaymentTemplate[], from: string, to: string): Result<PaymentTemplate[], TemplateError> {
  if (!validLabel(to) || to.length === 0) return { ok: false, error: { message: "Enter a template name of up to 48 plain characters." } };
  if (from !== to && list.some((entry) => entry.name === to)) return { ok: false, error: { message: "A template with this name already exists." } };
  if (!list.some((entry) => entry.name === from)) return { ok: false, error: { message: "That template no longer exists." } };
  return { ok: true, value: list.map((entry) => (entry.name === from ? { ...entry, name: to } : entry)) };
}

export const deleteTemplate = (list: readonly PaymentTemplate[], name: string): PaymentTemplate[] => list.filter((entry) => entry.name !== name);

export interface HeldAsset {
  code: string;
  issuer: string;
}

export interface TemplateFill {
  recipient: string;
  amount: string;
  asset: TemplateAsset;
  /** Saved contacts that look like the recipient without matching it. */
  lookalikes: Contact[];
}

/**
 * Values to put into the payment form. It never creates a draft. An issued asset the wallet no
 * longer holds (same code AND issuer) is reported, and no other asset is chosen instead.
 */
export function fillFromTemplate(template: PaymentTemplate, held: readonly HeldAsset[], contacts: Contact[]): Result<TemplateFill, TemplateError> {
  if (template.asset.type === "issued") {
    const { code, issuer } = template.asset;
    if (!held.some((asset) => asset.code === code && asset.issuer === issuer)) {
      return { ok: false, error: { message: `This account no longer holds ${code} from issuer ${issuer}. Add the trustline first; Feyo will not pick another asset.` } };
    }
  }
  return { ok: true, value: { recipient: template.recipient, amount: template.amount, asset: template.asset, lookalikes: lookalikes(contacts, template.recipient) } };
}
