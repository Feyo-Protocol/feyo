import { createDemoShopServer } from "./server";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const destination = process.env.FEYO_SHOP_DESTINATION;

if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer from 1 to 65535.");
}
if (!destination) {
  throw new Error("Set FEYO_SHOP_DESTINATION to a public Stellar Testnet recipient address.");
}

const pageUrl = process.env.FEYO_SHOP_URL ?? `http://localhost:${port}`;
const server = createDemoShopServer({ destination, pageUrl });
server.listen(port, host, () => {
  console.log(`Feyo Testnet demo shop listening on http://${host}:${port}. Test assets have no real value.`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close((error) => {
      if (error) {
        console.error("Demo shop server failed to stop cleanly.", error);
        process.exitCode = 1;
      }
    });
  });
}
