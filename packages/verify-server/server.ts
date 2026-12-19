import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  prepareTestnetPaymentVerification,
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
  type TestnetPaymentVerificationResult,
} from "../../src/lib/stellar/payment-verification";

/**
 * A small self-hosted HTTP service around the Feyo Testnet payment verifier.
 * It only reads from the fixed public Testnet Horizon. It never signs, submits, stores or logs requests.
 */

export interface VerifyServerOptions {
  verify?: (expected: ExpectedTestnetPayment) => Promise<TestnetPaymentVerificationResult>;
  maxBodyBytes?: number;
  timeoutMs?: number;
  /** Requests per client address per minute. */
  ratePerMinute?: number;
  now?: () => number;
}

const ALLOWED_FIELDS = ["transactionHash", "source", "destination", "amount", "asset"];

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  response.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store", ...headers });
  response.end(text);
}

class TooLarge extends Error {}

function readBody(request: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      // Keep draining without storing, so the refusal can still be sent on the open connection.
      if (size > limit) {
        chunks.length = 0;
        reject(new TooLarge());
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** One response per verifier result. Only `verified` is a 2xx; none of the others can look like success. */
export function mapResult(result: TestnetPaymentVerificationResult): { status: number; body: Record<string, unknown> } {
  switch (result.status) {
    case "verified": {
      const e = result.evidence;
      return { status: 200, body: { status: "verified", network: "testnet", transactionHash: e.transactionHash, ledger: e.ledger, ledgerClosedAt: e.ledgerClosedAt, operationId: e.operationId, amountStroops: e.amountStroops, asset: e.asset } };
    }
    case "not_found":
      return { status: 404, body: { status: "not_found", message: result.message } };
    case "failed":
      return { status: 409, body: { status: "failed", ledger: result.ledger, message: result.message } };
    case "mismatched":
      return { status: 409, body: { status: "mismatched", ledger: result.ledger, mismatches: result.mismatches, message: result.message } };
    case "invalid_request":
      return { status: 400, body: { status: "invalid_request", issues: result.issues, message: result.message } };
    case "unavailable":
      return { status: 503, body: { status: "unavailable", message: result.message } };
    case "malformed":
      return { status: 502, body: { status: "malformed", message: result.message } };
  }
}

export function createVerifyServer(options: VerifyServerOptions = {}): Server {
  const maxBody = options.maxBodyBytes ?? 4096;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const rate = options.ratePerMinute ?? 30;
  const now = options.now ?? Date.now;
  const verify = options.verify ?? ((expected) => verifyTestnetPaymentWithTimeout(expected, { timeoutMs }));
  const seen = new Map<string, number[]>();

  const allow = (client: string) => {
    const t = now();
    const recent = (seen.get(client) ?? []).filter((at) => t - at < 60_000);
    const ok = recent.length < rate;
    if (ok) recent.push(t);
    seen.set(client, recent);
    return ok;
  };

  return createServer(async (request, response) => {
    const path = (request.url ?? "").split("?")[0];
    if (path === "/v1/health") {
      if (request.method !== "GET") return send(response, 405, { error: "method_not_allowed" }, { Allow: "GET" });
      return send(response, 200, { status: "ok", network: "testnet" });
    }
    if (path !== "/v1/verify") return send(response, 404, { error: "not_found" });
    if (request.method !== "POST") return send(response, 405, { error: "method_not_allowed" }, { Allow: "POST" });
    if (!allow(request.socket.remoteAddress ?? "unknown")) return send(response, 429, { error: "rate_limited" }, { "Retry-After": "60" });
    if (!(request.headers["content-type"] ?? "").startsWith("application/json")) return send(response, 415, { error: "unsupported_media_type" });
    let text: string;
    try {
      text = await readBody(request, maxBody);
    } catch (error) {
      return send(response, error instanceof TooLarge ? 413 : 400, { error: error instanceof TooLarge ? "body_too_large" : "unreadable_body" });
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return send(response, 400, { error: "invalid_json" });
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return send(response, 400, { error: "body_must_be_an_object" });
    const fields = body as Record<string, unknown>;
    const extra = Object.keys(fields).find((key) => !ALLOWED_FIELDS.includes(key));
    if (extra) return send(response, 400, { error: "unknown_field", field: extra });
    const asset = fields.asset as Record<string, unknown> | undefined;
    if (typeof asset !== "object" || asset === null || (asset.type !== "native" && asset.type !== "issued") || Object.keys(asset).length !== (asset.type === "native" ? 1 : 3) || Object.keys(asset).some((key) => !["type", "code", "issuer"].includes(key))) {
      return send(response, 400, { error: "invalid_asset" });
    }
    for (const [name, value] of [["transactionHash", fields.transactionHash], ["source", fields.source], ["destination", fields.destination], ["amount", fields.amount]] as const) {
      if (typeof value !== "string") return send(response, 400, { error: "field_must_be_a_string", field: name });
    }
    if (asset.type === "issued" && (typeof asset.code !== "string" || typeof asset.issuer !== "string")) return send(response, 400, { error: "invalid_asset" });
    const assetType = asset.type as "native" | "issued";
    const prepared = prepareTestnetPaymentVerification({
      transactionHash: fields.transactionHash as string,
      source: fields.source as string,
      destination: fields.destination as string,
      amount: fields.amount as string,
      assetType,
      assetCode: assetType === "issued" ? (asset.code as string) : "",
      issuer: assetType === "issued" ? (asset.issuer as string) : "",
    });
    if (!prepared.ok) return send(response, 400, { status: "invalid_request", issues: prepared.issues });
    let mapped;
    try {
      mapped = mapResult(await verify(prepared.expected));
    } catch {
      mapped = { status: 503, body: { status: "unavailable", message: "The check could not be completed." } };
    }
    return send(response, mapped.status, mapped.body);
  });
}
