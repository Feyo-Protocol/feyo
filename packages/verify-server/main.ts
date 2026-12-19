import { createVerifyServer } from "./server";

const port = Number(process.env.PORT ?? 8787);
createVerifyServer().listen(port, process.env.HOST ?? "0.0.0.0", () => {
  console.log(`Feyo verify server listening on port ${port} (Stellar Testnet only).`);
});
