import { createDiscordServer } from "./server";

const publicKey = process.env.DISCORD_PUBLIC_KEY;
if (!publicKey) throw Error("Set DISCORD_PUBLIC_KEY");
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid PORT");
createDiscordServer({ publicKey }).listen(port, "127.0.0.1", () => {
  console.log("Feyo Testnet Discord interaction server listening on loopback.");
});
