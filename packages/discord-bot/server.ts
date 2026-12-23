import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createPublicKey, verify } from "node:crypto";
import { createBotDeps, describeVerification, looksLikeSecret } from "../telegram-bot/bot";
import { parseReceiptFragment } from "../../src/lib/payments/receipt-link";
import { createTestnetPaymentRequest, paymentRequestFragment } from "../../src/lib/payments/request";

const BASE = "https://feyo-silk.vercel.app";
const MAX_BODY = 16_384;
const ED25519_SPKI = "302a300506032b6570032100";
type Interaction = { type?: number; id?: string; application_id?: string; token?: string; data?: { name?: string; options?: { name?: string; value?: unknown }[] } };

function send(res: ServerResponse, status: number, body: unknown): void {
  const bytes = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(bytes), "cache-control": "no-store" });
  res.end(bytes);
}
function message(content: string) { return { content, allowed_mentions: { parse: [] as string[] } }; }
function option(data: Interaction["data"], name: string): string {
  const matches = data?.options?.filter(item => item.name === name) ?? [];
  return matches.length === 1 && typeof matches[0].value === "string" ? matches[0].value : "";
}
export function createDiscordServer(config: { publicKey: string; fetchImpl?: typeof fetch; now?: () => number }) {
  if (!/^[a-fA-F0-9]{64}$/.test(config.publicKey)) throw Error("DISCORD_PUBLIC_KEY must be 32-byte hex");
  const key = createPublicKey({ key: Buffer.from(ED25519_SPKI + config.publicKey, "hex"), format: "der", type: "spki" });
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  const consumed = new Map<string, number>();
  const deps = createBotDeps();
  return createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/interactions") return send(res, 404, { error: "not_found" });
    const chunks: Buffer[] = [];
    let length = 0, oversized = false;
    req.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > MAX_BODY) { oversized = true; chunks.length = 0; } else if (!oversized) chunks.push(chunk);
    });
    req.on("error", () => { if (!res.headersSent) send(res, 400, { error: "invalid_request" }); });
    req.on("end", () => {
      if (oversized) return send(res, 413, { error: "too_large" });
      const timestamp = req.headers["x-signature-timestamp"], signature = req.headers["x-signature-ed25519"];
      if (typeof timestamp !== "string" || !/^\d{1,12}$/.test(timestamp) ||
          typeof signature !== "string" || !/^[a-fA-F0-9]{128}$/.test(signature) ||
          Math.abs(now() - Number(timestamp) * 1000) > 300_000) return send(res, 401, { error: "unauthorized" });
      const body = Buffer.concat(chunks);
      if (!verify(null, Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signature, "hex"))) return send(res, 401, { error: "unauthorized" });
      for (const [id, until] of consumed) if (until <= now()) consumed.delete(id);
      const replayKey = timestamp + ":" + signature;
      if (consumed.has(replayKey) || consumed.size >= 10_000) return send(res, 401, { error: "unauthorized" });
      consumed.set(replayKey, now() + 300_000);
      let interaction: Interaction;
      try { interaction = JSON.parse(body.toString("utf8")) as Interaction; }
      catch { return send(res, 400, { error: "invalid_json" }); }
      if (!interaction || typeof interaction !== "object" || Array.isArray(interaction)) return send(res, 400, { error: "invalid_interaction" });
      if (interaction.type === 1) return send(res, 200, { type: 1 });
      if (interaction.type !== 2 || !/^\d{1,22}$/.test(interaction.application_id ?? "") ||
          !/^[A-Za-z0-9._-]{1,256}$/.test(interaction.token ?? "")) return send(res, 400, { error: "invalid_interaction" });
      const name = interaction.data?.name;
      if (name !== "verify" && name !== "request") return send(res, 200, { type: 4, data: { ...message("Unknown command."), flags: 64 } });
      // Respond before Horizon or Discord network requests so the interaction is acknowledged promptly.
      send(res, 200, { type: 5, data: { flags: 64 } });
      void (async () => {
        let output = "COULD NOT CHECK: the request could not be completed. Nothing was verified. Stellar Testnet, no real value.";
        try {
          if (name === "verify") {
            const input = option(interaction.data, "receipt");
            if (!input || input.length > 2048 || looksLikeSecret(input)) throw Error("invalid");
            const url = new URL(input);
            if (url.origin !== BASE || url.pathname !== "/app/receipt" || url.search) throw Error("invalid");
            const parsed = parseReceiptFragment(url.hash);
            if (!parsed) throw Error("invalid");
            output = describeVerification(await deps.verify(parsed.expected));
          } else {
            const address = option(interaction.data, "address"), amount = option(interaction.data, "amount");
            const code = option(interaction.data, "asset"), issuer = option(interaction.data, "issuer");
            if ([address, amount, code, issuer].some(looksLikeSecret)) throw Error("invalid");
            const asset = !code || code === "XLM" ? "XLM" : { code, issuer };
            if (asset === "XLM" && issuer) throw Error("invalid");
            const result = createTestnetPaymentRequest(address, amount, asset);
            if (!result.ok) throw Error("invalid");
            output = "Testnet request (not proof of payment):\n" + BASE + "/app/requests" + paymentRequestFragment(result.request) + "\nStellar Testnet, no real value.";
          }
        } catch { /* Keep the explicit not-verified result. Never log user text or tokens. */ }
        const endpoint = "https://discord.com/api/v10/webhooks/" + interaction.application_id + "/" + interaction.token + "/messages/@original";
        try {
          await fetchImpl(endpoint, { method: "PATCH", headers: { "content-type": "application/json" },
            body: JSON.stringify(message(output)), signal: AbortSignal.timeout(10_000), redirect: "error" });
        } catch { /* The ephemeral response may expire; never retry a different endpoint. */ }
      })();
    });
  });
}
