import { createServer } from "node:http";
import { verifySignature } from "./signing";

/**
 * Runnable entrypoint for the Feyo example webhook receiver container.
 * Verifies HMAC-SHA256 signatures and deduplicates by `operationId`.
 * Secrets are read from the environment only and are never logged.
 */

const secret = process.env.FEYO_WEBHOOK_SECRET ?? "";
const port = Number(process.env.PORT ?? 8789);
const host = process.env.HOST ?? "0.0.0.0";
const testMode = process.env.FEYO_TEST_MODE === "1";

if (secret.length < 16) {
  console.error("Set FEYO_WEBHOOK_SECRET (16+ characters) in the environment.");
  process.exit(1);
}

const handled = new Set<string>();
const received: Array<{ operationId: string; transactionHash: string; amount: string; event: string }> = [];
const MAX_BODY_BYTES = 16_384;

const server = createServer((request, response) => {
  const path = (request.url ?? "").split("?")[0];

  if (path === "/health" && request.method === "GET") {
    const body = JSON.stringify({ status: "ok", network: "testnet", receivedCount: received.length });
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
    response.end(body);
    return;
  }

  if (testMode && path === "/events" && request.method === "GET") {
    const body = JSON.stringify({ events: received });
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
    response.end(body);
    return;
  }

  if (request.method !== "POST" || (path !== "/" && path !== "/hooks/feyo")) {
    response.writeHead(404).end("not found");
    return;
  }

  let size = 0;
  let tooLarge = false;
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      chunks.length = 0;
      return;
    }
    chunks.push(chunk);
  });
  request.on("end", () => {
    if (tooLarge) {
      response.writeHead(413).end("body too large");
      return;
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const check = verifySignature({
      secret,
      timestamp: request.headers["x-feyo-timestamp"] as string | undefined,
      signature: request.headers["x-feyo-signature"] as string | undefined,
      body,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (!check.ok) {
      response.writeHead(401).end(check.reason);
      return;
    }
    try {
      const message = JSON.parse(body) as Record<string, unknown>;
      if (typeof message.operationId === "string" && !handled.has(message.operationId)) {
        handled.add(message.operationId);
        received.push({
          operationId: message.operationId,
          transactionHash: typeof message.transactionHash === "string" ? message.transactionHash : "",
          amount: typeof message.amount === "string" ? message.amount : "",
          event: typeof message.event === "string" ? message.event : "",
        });
        console.log(`Received signed incoming_payment_seen event (operationId=${message.operationId}).`);
      }
      response.writeHead(200).end("ok");
    } catch {
      response.writeHead(400).end("bad body");
    }
  });
});

function shutdown(signalName: string) {
  console.log(`Stopping Feyo example receiver cleanly (${signalName})...`);
  server.close(() => process.exit(0));
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(port, host, () => {
  console.log(`Feyo example webhook receiver listening on port ${port} (Stellar Testnet only).`);
});
