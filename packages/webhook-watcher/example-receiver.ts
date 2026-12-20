import { createServer, type Server } from "node:http";
import { verifySignature } from "./signing";

/**
 * Example receiver. It refuses a wrong signature and an old timestamp, and ignores a repeated
 * `operationId`, because the watcher may deliver the same message more than once.
 */
export function createExampleReceiver(secret: string, onPayment: (message: Record<string, unknown>) => void, nowSeconds = () => Math.floor(Date.now() / 1000)): Server {
  const handled = new Set<string>();
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const check = verifySignature({
        secret,
        timestamp: request.headers["x-feyo-timestamp"] as string | undefined,
        signature: request.headers["x-feyo-signature"] as string | undefined,
        body,
        nowSeconds: nowSeconds(),
      });
      if (!check.ok) {
        response.writeHead(401).end(check.reason);
        return;
      }
      try {
        const message = JSON.parse(body) as Record<string, unknown>;
        if (typeof message.operationId === "string" && !handled.has(message.operationId)) {
          handled.add(message.operationId);
          onPayment(message);
        }
        response.writeHead(200).end("ok");
      } catch {
        response.writeHead(400).end("bad body");
      }
    });
  });
}
