"use strict";
const statusNode = document.getElementById("status");
const resultNode = document.getElementById("result");
const allowedHost = "feyo-silk.vercel.app";
const horizon = "https://horizon-testnet.stellar.org";
function keyValid(value) {
  if (!/^G[A-Z2-7]{55}$/.test(value)) return false;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, acc = 0; const bytes = [];
  for (const c of value) {
    acc = (acc << 5) | alphabet.indexOf(c); bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  if (bits !== 0 || bytes.length !== 35 || bytes[0] !== 48) return false;
  let crc = 0;
  for (const b of bytes.slice(0, 33)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = ((crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1) & 65535;
  }
  return bytes[33] === (crc & 255) && bytes[34] === (crc >> 8);
}
function show(message, data = "") { statusNode.textContent = message; resultNode.textContent = data; }
function requestPreview(value) {
  let url;
  try { url = new URL(value); } catch { throw Error("Invalid link."); }
  if (url.protocol !== "https:" || url.hostname !== allowedHost || url.port || url.username || url.password) {
    throw Error("Warning: this link does not point to the official Feyo site.");
  }
  if (url.pathname !== "/app/requests" || url.search || !url.hash || url.hash.length > 512) throw Error("Invalid or changed Feyo request link.");
  const fragment = url.hash.slice(1);
  if (/%(?![0-9a-f]{2})/i.test(fragment)) throw Error("Invalid or changed Feyo request link.");
  const p = new URLSearchParams(fragment), v = p.get("v");
  const keys = v === "1" ? ["v", "network", "asset", "to", "amount"] : v === "2" ? ["v", "network", "code", "issuer", "to", "amount"] :
    v === "3" ? (p.has("asset") ? ["v", "network", "asset", "to", "amount", "expires"] : ["v", "network", "code", "issuer", "to", "amount", "expires"]) : [];
  if (!keys.length || [...p.keys()].length !== keys.length || keys.some(k => p.getAll(k).length !== 1) ||
      p.get("network") !== "testnet" || !keyValid(p.get("to") || "") ||
      !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(p.get("amount") || "") || !/[1-9]/.test(p.get("amount") || "")) throw Error("Invalid or changed Feyo request link.");
  // Version 3 adds an expiry (Unix seconds) to either request form; see src/lib/payments/request.ts.
  const expires = v === "3" ? Number(p.get("expires")) : null;
  if (expires !== null && (!/^[1-9]\d{0,12}$/.test(p.get("expires") || "") || expires > 8640000000000)) throw Error("Invalid or changed Feyo request link.");
  let asset;
  if (p.has("asset") && p.get("asset") === "XLM") asset = "XLM (native)";
  else if (p.has("code") && /^[A-Za-z0-9]{1,12}$/.test(p.get("code") || "") && (p.get("code") || "").toUpperCase() !== "XLM" && keyValid(p.get("issuer") || "")) asset = (p.get("code") || "") + "\nIssuer: " + p.get("issuer");
  else throw Error("Invalid or changed Feyo request link.");
  return "Recipient: " + p.get("to") + "\nAmount: " + p.get("amount") + "\nAsset: " + asset + (expires === null ? "" : "\nExpires: " + new Date(expires * 1000).toISOString() + (Date.now() >= expires * 1000 ? " (expired)" : "")) + "\n\nAnyone can create or change a request. Confirm the full address and amount independently; this link is not authenticated.";
}
async function inspect() {
  const item = (await chrome.storage.session.get("inspected")).inspected;
  if (!item) return;
  // A selection can only be inspected once; data disappears when browser session ends.
  await chrome.storage.session.remove("inspected");
  if (item.unsafe || /(?:^|[^A-Z2-7])S[A-Z2-7]{55}(?:$|[^A-Z2-7])/i.test(item.text)) return show("Secret-like input refused. Never share secret keys.");
  const value = item.text;
  if (!value) return show("Select a public address, transaction hash or Feyo link.");
  if (item.source === "link" || /^https?:/i.test(value)) {
    try { return show("Feyo Testnet request preview", requestPreview(value)); }
    catch (e) { return show(e.message); }
  }
  const hash = /^[a-f0-9]{64}$/i.test(value);
  if (!hash && !keyValid(value)) return show("Invalid public Stellar address or transaction hash.");
  show("Loading Testnet data…");
  try {
    const response = await fetch(horizon + (hash ? "/transactions/" + value.toLowerCase() : "/accounts/" + value), { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000) });
    if (response.status === 404) return show(hash ? "Transaction not found on Testnet." : "Account not found on Testnet.");
    if (!response.ok) throw Error("Horizon returned HTTP " + response.status);
    const data = await response.json();
    if (hash) {
      if (data.hash !== value.toLowerCase() || typeof data.successful !== "boolean") throw Error("Unexpected Horizon response.");
      return show("Testnet transaction", "Hash: " + data.hash + "\nSuccessful: " + String(data.successful) + "\nLedger: " + String(data.ledger ?? "unknown") + "\nThis does not establish the purpose of a payment.");
    }
    if (data.account_id !== value || !Array.isArray(data.balances)) throw Error("Unexpected Horizon response.");
    const balances = data.balances.slice(0, 30).map(b => String(b.balance ?? "?") + " " + String(b.asset_type === "native" ? "XLM" : b.asset_code ?? "?") + (b.asset_issuer ? " · issuer " + String(b.asset_issuer) : ""));
    return show("Testnet account exists. This does not mean it is safe.", "Address: " + value + "\n" + balances.join("\n") + (data.balances.length > 30 ? "\nAdditional balances omitted." : ""));
  } catch (e) { show("Could not load Testnet data: " + String(e.message || "network error")); }
}
void inspect();
