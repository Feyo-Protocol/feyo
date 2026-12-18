import { isValidStellarDestinationAddress } from "../stellar/address";

export type Contact = { label: string; address: string };
export const contactKey = "feyo.testnet.contacts.v1";
export const contactLimit = 50;

export function validLabel(label: unknown): label is string {
  return (
    typeof label === "string" &&
    label.length <= 48 &&
    label.trim() === label &&
    /[\p{L}\p{N}\p{S}\p{P}]/u.test(label) &&
    !/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]|[^\S ]/u.test(label)
  );
}

export function validContacts(list: unknown): list is Contact[] {
  if (!Array.isArray(list) || list.length > contactLimit) return false;
  const seen = new Set<string>();
  for (const entry of list) {
    if (
      !entry ||
      Object.keys(entry).length !== 2 ||
      !validLabel(entry.label) ||
      !isValidStellarDestinationAddress(entry.address) ||
      seen.has(entry.address)
    )
      return false;
    seen.add(entry.address);
  }
  return true;
}

export function parseContacts(raw: string | null): Contact[] {
  if (!raw || raw.length > 20000) return [];
  try {
    const data = JSON.parse(raw);
    return data?.version === 1 && validContacts(data.contacts)
      ? data.contacts
      : [];
  } catch {
    return [];
  }
}

export function lookalikes(contacts: Contact[], address: string) {
  if (
    !isValidStellarDestinationAddress(address) ||
    contacts.some((c) => c.address === address)
  )
    return [];
  return contacts.filter(
    (c) =>
      c.address.slice(0, 4) === address.slice(0, 4) &&
      c.address.slice(-4) === address.slice(-4),
  );
}
