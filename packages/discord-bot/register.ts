const app = process.env.DISCORD_APPLICATION_ID ?? "";
const token = process.env.DISCORD_BOT_TOKEN ?? "";
if (!/^\d{1,22}$/.test(app) || !/^[A-Za-z0-9._-]{10,256}$/.test(token)) throw Error("Set DISCORD_APPLICATION_ID and DISCORD_BOT_TOKEN");
const stringOption = (name: string, description: string, required: boolean) => ({ type: 3, name, description, required });
const commands = [
  { name: "verify", description: "Check a Feyo Testnet receipt", options: [stringOption("receipt", "Complete Feyo receipt link", true)] },
  { name: "request", description: "Create a Testnet payment request", options: [
    stringOption("address", "Recipient public address", true), stringOption("amount", "Exact amount", true),
    stringOption("asset", "XLM or issued asset code", false), stringOption("issuer", "Issued asset issuer", false),
  ] },
];
fetch("https://discord.com/api/v10/applications/" + app + "/commands", {
  method: "PUT", headers: { authorization: "Bot " + token, "content-type": "application/json" },
  body: JSON.stringify(commands), redirect: "error", signal: AbortSignal.timeout(10_000),
}).then(response => {
  if (!response.ok) throw Error("Discord command registration failed");
  console.log("Testnet commands registered.");
}).catch(() => { console.error("Discord command registration failed. Check configuration."); process.exitCode = 1; });

export {};
