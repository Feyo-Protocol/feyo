"use client";

import { useState, useSyncExternalStore } from "react";
import { groupBatchCsv } from "../../lib/payments/group-batch";
import { groupFromFragment } from "../../lib/payments/recipient-groups";
import { useContacts, useGroups } from "./recipient-store";
import { usePrivacySettings } from "@/components/privacy/PrivacySettings";

function subscribe(update: () => void) {
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
}

/** Fills batch rows from a saved group. It only writes CSV text; every check stays in `batch.ts`. */
export function GroupPayment({ disabled, connected, onRows }: { disabled: boolean; connected: boolean; onRows: (csv: string) => void }) {
  const { hideBalances } = usePrivacySettings();
  const contacts = useContacts();
  const groups = useGroups();
  const linked = useSyncExternalStore(subscribe, () => groupFromFragment(window.location.hash), () => null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [left, setLeft] = useState<string[]>([]);
  const [asset, setAsset] = useState("XLM");

  const name = chosen ?? linked ?? "";
  const group = groups.find((item) => item.name === name);
  if (groups.length === 0) return linked === null ? null : <p role="status">The linked group is not saved in this browser.</p>;
  const included = group?.members.filter((address) => !left.includes(address)) ?? [];

  return <fieldset className="group-payment" disabled={disabled}>
    <legend>Pay a saved group</legend>
    <div className="draft-form">
      <label htmlFor="batch-group">Group</label>
      <select id="batch-group" value={group?.name ?? ""} onChange={(event) => { setChosen(event.target.value); setAmounts({}); setLeft([]); }}>
        <option value="">Choose a group</option>
        {groups.map((item) => <option key={item.name} value={item.name}>{item.name} ({item.members.length})</option>)}
      </select>
      {name !== "" && !group && <p role="status">This group is not saved in this browser.</p>}
      {group && <>
        {!connected && <p>Connect your wallet first. Connecting or changing the wallet clears the amounts you enter.</p>}
        <label htmlFor="batch-group-asset">Asset for every row (XLM or CODE:G_ISSUER)</label>
        <input id="batch-group-asset" value={asset} autoComplete="off" spellCheck={false} onChange={(event) => setAsset(event.target.value)} />
        <ul>{group.members.map((address, index) => {
          const label = contacts.find((contact) => contact.address === address)?.label ?? "";
          const include = !left.includes(address);
          return <li key={address}>
            <label className="check-row"><input type="checkbox" checked={include} onChange={(event) => setLeft((previous) => event.target.checked ? previous.filter((item) => item !== address) : [...previous, address])} /> <span>Include <bdi>{label}</bdi><code>{address}</code></span></label>
            {include && <><label htmlFor={`batch-group-amount-${index}`}>Amount for <bdi>{label}</bdi></label>
              <input id={`batch-group-amount-${index}`} type={hideBalances ? "password" : "text"} inputMode="decimal" placeholder="0.00" autoComplete="off" value={amounts[address] ?? ""} onChange={(event) => setAmounts({ ...amounts, [address]: event.target.value })} /></>}
          </li>;
        })}</ul>
        <button type="button" className="refresh-button" disabled={included.length === 0} onClick={() => onRows(groupBatchCsv(included.map((address) => ({ address, amount: amounts[address] ?? "" })), asset))}>Use these rows</button>
        <p>This replaces the CSV contents below. Nothing is signed or sent.</p>
      </>}
    </div>
  </fieldset>;
}
