import { contactKey, contactLimit, parseContacts, validContacts, validLabel, type Contact } from "./contacts";
import { isValidStellarDestinationAddress } from "../stellar/address";

/** A named list of saved recipients. Only addresses are stored; labels always come from the recipients. */
export type RecipientGroup = { name: string; members: string[] };
export const groupKey = "feyo.testnet.recipient-groups.v1";
export const groupLimit = 20;
const maxStored = 100_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const nameKey = (name: string) => name.normalize("NFKC").toLowerCase();

export function validGroups(list: unknown): list is RecipientGroup[] {
  if (!Array.isArray(list) || list.length > groupLimit) return false;
  const names = new Set<string>();
  for (const group of list) {
    if (!group || Object.keys(group).length !== 2 || !validLabel(group.name) || names.has(nameKey(group.name))) return false;
    if (!Array.isArray(group.members) || group.members.length > contactLimit || new Set(group.members).size !== group.members.length) return false;
    if (!group.members.every((member: unknown) => isValidStellarDestinationAddress(member as string))) return false;
    names.add(nameKey(group.name));
  }
  return true;
}

export function validStoredGroups(raw: string): boolean {
  if (raw.length > maxStored) return false;
  try {
    const data = JSON.parse(raw);
    return data?.version === 1 && validGroups(data.groups);
  } catch {
    return false;
  }
}

/** Removes members that are not saved recipients, so a group can never offer a deleted address. */
export function keepSavedMembers(groups: readonly RecipientGroup[], contacts: readonly Contact[]): RecipientGroup[] {
  const saved = new Set(contacts.map((contact) => contact.address));
  return groups.map((group) => ({ name: group.name, members: group.members.filter((member) => saved.has(member)) }));
}

export function parseGroups(raw: string | null, contacts: readonly Contact[]): RecipientGroup[] {
  return raw !== null && validStoredGroups(raw) ? keepSavedMembers(JSON.parse(raw).groups, contacts) : [];
}

export function saveGroups(storage: Store, groups: RecipientGroup[]): void {
  if (!validGroups(groups)) throw new Error("Invalid recipient groups.");
  storage.setItem(groupKey, JSON.stringify({ version: 1, groups }));
}

/** Saves recipients and updates the groups with them. If either write fails, both keep their old value. */
export function saveRecipients(storage: Store, contacts: Contact[]): void {
  if (!validContacts(contacts)) throw new Error("Invalid recipients.");
  const before = storage.getItem(groupKey);
  const updated = before !== null && validStoredGroups(before)
    ? JSON.stringify({ version: 1, groups: parseGroups(before, contacts) }) : before;
  try {
    if (updated !== null && updated !== before) storage.setItem(groupKey, updated);
    storage.setItem(contactKey, JSON.stringify({ version: 1, contacts }));
  } catch (error) {
    if (before !== null && updated !== before) storage.setItem(groupKey, before);
    throw error;
  }
}

export type GroupChange = { ok: true; groups: RecipientGroup[] } | { ok: false; message: string };

/** Adds a group, or replaces the one called `previousName`. */
export function putGroup(groups: readonly RecipientGroup[], group: RecipientGroup, previousName?: string): GroupChange {
  if (!validLabel(group.name)) return { ok: false, message: "Use a visible group name of 1–48 characters without hidden characters or surrounding spaces." };
  if (group.members.length === 0) return { ok: false, message: "Choose at least one recipient." };
  const others = groups.filter((item) => item.name !== previousName);
  if (others.some((item) => nameKey(item.name) === nameKey(group.name))) return { ok: false, message: "A group with this name already exists." };
  if (others.length >= groupLimit) return { ok: false, message: `Save up to ${groupLimit} groups.` };
  const position = groups.findIndex((item) => item.name === previousName);
  const next = [...others];
  next.splice(position < 0 ? others.length : position, 0, group);
  return validGroups(next) ? { ok: true, groups: next } : { ok: false, message: "Check the group name and recipients." };
}

/** Reads groups against the saved recipients in the same storage. */
export function readGroups(storage: Pick<Storage, "getItem">): RecipientGroup[] {
  return parseGroups(storage.getItem(groupKey), parseContacts(storage.getItem(contactKey)));
}

/** The group name stays in the URL fragment, which browsers do not send to the server. */
export const groupFragment = (name: string) => `#group=${encodeURIComponent(name)}`;

export function groupFromFragment(fragment: string): string | null {
  if (!fragment.startsWith("#group=")) return null;
  try {
    return decodeURIComponent(fragment.slice("#group=".length));
  } catch {
    return null;
  }
}
