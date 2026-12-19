"use client";

import { useState, useSyncExternalStore } from "react";
import {
  contactKey,
  contactLimit,
  parseContacts,
  validContacts,
  validLabel,
  lookalikes,
  type Contact,
} from "../../lib/payments/contacts";
import { isValidStellarDestinationAddress, parseStellarDestination } from "../../lib/stellar/address";

function read() {
  try {
    return localStorage.getItem(contactKey);
  } catch {
    return null;
  }
}
function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(contactKey, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(contactKey, refresh);
  };
}
function useContacts() {
  return parseContacts(useSyncExternalStore(subscribe, read, () => null));
}

function MuxedAddressDetails({ address }: { address: string }) {
  const parsed = parseStellarDestination(address);
  if (!parsed || parsed.muxedId === undefined) return null;
  return <small>Muxed destination · base account <code>{parsed.baseAddress}</code> · recipient ID <code>{parsed.muxedId}</code></small>;
}

export function RecipientWarning({ address }: { address: string }) {
  const matches = lookalikes(useContacts(), address);
  if (!matches.length) return null;
  return (
    <div className="recipient-warning" role="alert">
      <strong>
        Lookalike address. Check the full recipient before paying.
      </strong>
      {matches.map((contact) => (
        <div key={contact.address}>
          Saved as <bdi>{contact.label}</bdi>
          <code>{contact.address}</code>
          Different characters are underlined in the new address
          <code>
            {Array.from(address, (char, i) =>
              contact.address[i] === char ? char : <mark key={i}>{char}</mark>,
            )}
          </code>
        </div>
      ))}
    </div>
  );
}

export function Recipients({
  address,
  choose,
}: {
  address: string;
  choose: (address: string) => void;
}) {
  const contacts = useContacts();
  const [label, setLabel] = useState("");
  const [message, setMessage] = useState("");
  const saved = contacts.find((c) => c.address === address);
  function write(next: Contact[], success: string) {
    if (!validContacts(next))
      return setMessage(
        "Check the address and label. Save up to " +
          contactLimit +
          " unique recipients.",
      );
    try {
      localStorage.setItem(
        contactKey,
        JSON.stringify({ version: 1, contacts: next }),
      );
      window.dispatchEvent(new Event(contactKey));
      setLabel("");
      setMessage(success);
    } catch {
      setMessage(
        "Browser storage unavailable. You can still enter a recipient manually.",
      );
    }
  }
  function save() {
    if (!validLabel(label))
      return setMessage(
        "Use a visible label of 1–48 characters without hidden characters or surrounding spaces.",
      );
    if (saved)
      write(
        contacts.map((c) => (c.address === address ? { address, label } : c)),
        "Recipient renamed.",
      );
    else write([...contacts, { address, label }], "Recipient saved.");
  }
  return (
    <div className="recipients">
      <RecipientWarning address={address} />
      {saved && (
        <p>
          Selected <bdi>{saved.label}</bdi>
          <code>{address}</code>
          <MuxedAddressDetails address={address} />
        </p>
      )}
      <details>
        <summary>Saved recipients ({contacts.length})</summary>
        <p>
          Only in this browser. Labels are personal notes and do not verify
          identity.
        </p>
        <label htmlFor="contact-label">Recipient label</label>
        <input
          id="contact-label"
          value={label}
          maxLength={48}
          autoComplete="off"
          onChange={(e) => {
            setLabel(e.target.value);
            setMessage("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
        />
        <button
          className="refresh-button"
          type="button"
          disabled={!isValidStellarDestinationAddress(address)}
          onClick={save}
        >
          {saved ? "Rename recipient" : "Save recipient"}
        </button>
        <span role="status">{message}</span>
        {contacts.map((c) => (
          <div key={c.address}>
            <bdi>{c.label}</bdi>
            <code>{c.address}</code>
            <MuxedAddressDetails address={c.address} />
            <button
              className="refresh-button"
              type="button"
              onClick={() => {
                choose(c.address);
                setLabel(c.label);
                setMessage("");
              }}
            >
              Choose <bdi>{c.label}</bdi>
            </button>
            <button
              className="refresh-button"
              type="button"
              onClick={() =>
                write(
                  contacts.filter((item) => item.address !== c.address),
                  "Recipient deleted.",
                )
              }
            >
              Delete <bdi>{c.label}</bdi>
            </button>
          </div>
        ))}
      </details>
    </div>
  );
}
