"use client";

import { useEffect, useRef, useState } from "react";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
import { addSavedToken, readContractToken, parseSavedTokens, removeSavedToken, serializeSavedTokens, TOKEN_STORAGE_KEY, type ContractTokenView } from "@/lib/stellar/contract-tokens";

type TokenState = { contract: string; view?: ContractTokenView; error?: string; loading?: boolean };

export function ContractTokenPanel({ account }: { account?: string }) {
  const [saved, setSaved] = useState<string[]>(() => {
    try { return typeof window === "undefined" ? [] : parseSavedTokens(localStorage.getItem(TOKEN_STORAGE_KEY)); } catch { return []; }
  });
  const [states, setStates] = useState<TokenState[]>([]);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    request.current?.abort();
    if (!account) return;
    const controller = new AbortController();
    request.current = controller;
    void Promise.all(saved.map(async (contract): Promise<TokenState> => {
      try { return { contract, view: await readContractToken(contract, account, { signal: controller.signal }) }; }
      catch (error: unknown) { return { contract, error: error instanceof Error ? error.message : "Token could not be read." }; }
    })).then((next) => { if (!controller.signal.aborted) setStates(next); });
    return () => controller.abort();
  }, [account, saved]);

  function persist(next: string[]) {
    setSaved(next);
    try { localStorage.setItem(TOKEN_STORAGE_KEY, serializeSavedTokens(next)); } catch { setNotice("Browser storage is unavailable; the token was not saved."); }
  }
  function add() {
    const result = addSavedToken(saved, input.trim());
    if (!result.ok) { setNotice(result.error.message); return; }
    persist(result.value); setInput(""); setNotice("Token added. Reading its Testnet balance by simulation…");
  }
  function reload(contract: string) {
    if (!account) return;
    setStates((current) => current.map((item) => item.contract === contract ? { ...item, loading: true, error: undefined } : item));
    void readContractToken(contract, account).then((view) => setStates((current) => current.map((item) => item.contract === contract ? { contract, view } : item)))
      .catch((error: unknown) => setStates((current) => current.map((item) => item.contract === contract ? { contract, error: error instanceof Error ? error.message : "Token could not be read." } : item)));
  }
  return <section className="workspace-card token-panel" aria-labelledby="token-panel-title">
    <div className="card-heading"><div><p className="card-kicker">SEP-41 · READ ONLY</p><h2 id="token-panel-title">Contract token balances</h2></div></div>
    <p>Add a Testnet contract address to read its name, symbol, decimals and exact balance. Soroban simulation is used; nothing is signed or submitted. Contract text is untrusted, so the address is always shown.</p>
    <div className="form-row"><div><label htmlFor="token-contract">Token contract address</label><input id="token-contract" value={input} onChange={(event) => setInput(event.target.value)} placeholder="C…" spellCheck={false} /></div><button type="button" className="refresh-button" disabled={!account} onClick={add}>Add token</button></div>
    {!account ? <p>Connect a Testnet account to read token balances.</p> : states.length === 0 ? <p>No contract tokens saved in this browser.</p> : <ul>{states.map((state) => <li key={state.contract}>
      {state.loading ? <span>Reading <code>{state.contract}</code>…</span> : state.view ? <><strong>{state.view.symbol} · {state.view.name}</strong> — <SensitiveAmount value={state.view.balance} /> (decimals {state.view.decimals})<br /><code>{state.contract}</code></> : <><strong>Token unavailable</strong> — {state.error}<br /><code>{state.contract}</code></>}
      <button type="button" className="refresh-button" onClick={() => reload(state.contract)}>Refresh</button>{<button type="button" className="refresh-button" onClick={() => persist(removeSavedToken(saved, state.contract))}>Remove</button>}
    </li>)}</ul>}
    <p role="status">{notice}</p>
  </section>;
}
