"use strict";
const realFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const target = new URL(typeof input === "string" ? input : input.url || input.toString());
  if (target.origin !== "https://horizon-testnet.stellar.org") return Promise.reject(new Error("Unexpected network access in fixture"));
  return realFetch("http://127.0.0.1:18765" + target.pathname + target.search, options);
};
