"use client";

import { useSyncExternalStore } from "react";
import { contactKey, parseContacts, type Contact } from "../../lib/payments/contacts";
import { groupKey, parseGroups, type RecipientGroup } from "../../lib/payments/recipient-groups";

const CHANGED = "feyo:recipients-changed";

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(CHANGED, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(CHANGED, refresh);
  };
}

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** The browser's own storage event reaches other tabs only, so tell this tab too. */
export function announceRecipientChange() {
  window.dispatchEvent(new Event(CHANGED));
}

export function useContacts(): Contact[] {
  return parseContacts(useSyncExternalStore(subscribe, () => read(contactKey), () => null));
}

export function useGroups(): RecipientGroup[] {
  const contacts = useContacts();
  return parseGroups(useSyncExternalStore(subscribe, () => read(groupKey), () => null), contacts);
}
