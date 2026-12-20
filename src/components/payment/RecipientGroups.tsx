"use client";

import Link from "next/link";
import { useState } from "react";
import { groupFragment, putGroup, readGroups, saveGroups, type RecipientGroup } from "../../lib/payments/recipient-groups";
import { announceRecipientChange, useContacts, useGroups } from "./recipient-store";

export function RecipientGroups() {
  const contacts = useContacts();
  const groups = useGroups();
  const [editing, setEditing] = useState<string | undefined>();
  const [name, setName] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const labelOf = (address: string) => contacts.find((contact) => contact.address === address)?.label ?? "";

  function reset(text: string) { setEditing(undefined); setName(""); setMembers([]); setMessage(text); }
  function edit(group: RecipientGroup) { setEditing(group.name); setName(group.name); setMembers(group.members); setMessage(""); document.getElementById("group-name")?.focus(); }

  // Always starts from what is stored now, so a change made in another tab is not overwritten.
  function write(change: (current: RecipientGroup[]) => ReturnType<typeof putGroup>, success: string) {
    try {
      const result = change(readGroups(localStorage));
      if (!result.ok) { setMessage(result.message); return; }
      saveGroups(localStorage, result.groups);
      announceRecipientChange();
      reset(success);
    } catch {
      setMessage("Browser storage is unavailable. Nothing was saved.");
    }
  }

  return <section className="workspace-card" aria-labelledby="recipient-groups-title">
    <h2 id="recipient-groups-title">Recipient groups</h2>
    <p>Group saved recipients you often pay together, such as “Team”. Groups are kept only in this browser and hold no amounts.</p>
    {contacts.length === 0 ? <p>Save or import recipients first.</p> : <form className="draft-form" onSubmit={(event) => {
      event.preventDefault();
      const chosen = contacts.filter((contact) => members.includes(contact.address)).map((contact) => contact.address);
      write((current) => putGroup(current, { name: name.trim(), members: chosen }, editing), editing === undefined ? "Group saved." : "Group updated.");
    }}>
      <h3>{editing === undefined ? "New group" : <>Edit <bdi>{editing}</bdi></>}</h3>
      <label htmlFor="group-name">Group name</label>
      <input id="group-name" value={name} maxLength={48} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      <fieldset className="incoming-filter"><legend>Recipients in this group</legend>
        {contacts.map((contact) => <label className="check-row" key={contact.address}>
          <input type="checkbox" checked={members.includes(contact.address)} onChange={(event) => setMembers((previous) => event.target.checked ? [...previous, contact.address] : previous.filter((address) => address !== contact.address))} />
          <span><bdi>{contact.label}</bdi> <code>{contact.address}</code></span>
        </label>)}
      </fieldset>
      <div className="group-actions">
        <button type="submit" className="refresh-button">{editing === undefined ? "Save group" : "Update group"}</button>
        {editing !== undefined && <button type="button" className="refresh-button" onClick={() => reset("")}>Cancel editing</button>}
      </div>
    </form>}
    <p role="status">{message}</p>
    <ul className="recipient-groups">{groups.map((group) => <li key={group.name} data-testid="recipient-group">
      <h3><bdi>{group.name}</bdi> ({group.members.length})</h3>
      <p>{group.members.length === 0 ? "No saved recipients left in this group." : group.members.map(labelOf).join(", ")}</p>
      <div className="group-actions">
        {group.members.length > 0 && <Link href={"/app/batch" + groupFragment(group.name)}>Pay <bdi>{group.name}</bdi></Link>}
        <button type="button" className="refresh-button" onClick={() => edit(group)}>Edit <bdi>{group.name}</bdi></button>
        <button type="button" className="refresh-button" onClick={() => write((current) => ({ ok: true, groups: current.filter((item) => item.name !== group.name) }), "Group deleted. Its recipients are still saved.")}>Delete <bdi>{group.name}</bdi></button>
      </div>
    </li>)}</ul>
  </section>;
}
