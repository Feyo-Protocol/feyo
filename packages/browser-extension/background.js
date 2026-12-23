"use strict";
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "inspect", title: "Inspect with Feyo Testnet", contexts: ["selection", "link"] });
});
chrome.contextMenus.onClicked.addListener(async (info) => {
  const value = info.linkUrl || info.selectionText || "";
  // Never persist a selected secret, including when it appears within a larger selection.
  let decoded = value;
  try { decoded = decodeURIComponent(value); } catch { /* Invalid URL encoding remains unmodified. */ }
  const unsafe = /(?:^|[^A-Z2-7])S[A-Z2-7]{55}(?:$|[^A-Z2-7])/i.test(value) || /(?:^|[^A-Z2-7])S[A-Z2-7]{55}(?:$|[^A-Z2-7])/i.test(decoded);
  const text = unsafe ? "" : value.trim().slice(0, 5000);
  await chrome.storage.session.set({ inspected: { text, unsafe, source: info.linkUrl ? "link" : "selection" } });
  await chrome.action.openPopup();
});
