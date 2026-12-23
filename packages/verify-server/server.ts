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
  /** Requests per client address per minute. A batch counts once per item. */
  ratePerMinute?: number;
  now?: () => number;
  /** Serve Prometheus metrics at GET /metrics. Off by default. */
  metricsEnabled?: boolean;
  /** How many batch items are checked at the same time. */
  batchConcurrency?: number;
  /** Total time budget for one batch request. */
  batchTimeoutMs?: number;
  maxBatchBodyBytes?: number;
}

export const MAX_BATCH_ITEMS = 50;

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


const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/** In-memory Prometheus counters. Labels only ever hold route, HTTP status
 * and result status: never addresses, hashes or amounts. */
class Metrics {
  private requests = new Map<string, number>();
  private results = new Map<string, number>();
  private horizonErrors = new Map<string, number>();
  private durations = new Map<string, { buckets: number[]; sum: number; count: number }>();

  request(route: string, status: number, seconds: number) {
    const key = `${route}|${status}`;
    this.requests.set(key, (this.requests.get(key) ?? 0) + 1);
    const duration = this.durations.get(route) ?? { buckets: DURATION_BUCKETS.map(() => 0), sum: 0, count: 0 };
    DURATION_BUCKETS.forEach((bucket, i) => { if (seconds <= bucket) duration.buckets[i] += 1; });
    duration.sum += seconds;
    duration.count += 1;
    this.durations.set(route, duration);
  }
  result(status: string) {
    this.results.set(status, (this.results.get(status) ?? 0) + 1);
    if (status === "unavailable" || status === "malformed") {
      this.horizonErrors.set(status, (this.horizonErrors.get(status) ?? 0) + 1);
    }
  }
  render(): string {
    const lines: string[] = [];
    lines.push("# HELP feyo_verify_requests_total HTTP requests by route and status.");
    lines.push("# TYPE feyo_verify_requests_total counter");
    for (const [key, value] of [...this.requests].sort()) {
      const [route, status] = key.split("|");
      lines.push(`feyo_verify_requests_total{route="${route}",status="${status}"} ${value}`);
    }
    lines.push("# HELP feyo_verify_results_total Payment check results by status.");
    lines.push("# TYPE feyo_verify_results_total counter");
    for (const [status, value] of [...this.results].sort()) {
      lines.push(`feyo_verify_results_total{status="${status}"} ${value}`);
    }
    lines.push("# HELP feyo_verify_horizon_errors_total Checks that failed because Horizon evidence was unavailable or malformed.");
    lines.push("# TYPE feyo_verify_horizon_errors_total counter");
    for (const [kind, value] of [...this.horizonErrors].sort()) {
      lines.push(`feyo_verify_horizon_errors_total{kind="${kind}"} ${value}`);
    }
    lines.push("# HELP feyo_verify_request_duration_seconds HTTP request duration in seconds.");
    lines.push("# TYPE feyo_verify_request_duration_seconds histogram");
    for (const [route, duration] of [...this.durations].sort()) {
      DURATION_BUCKETS.forEach((bucket, i) => {
        lines.push(`feyo_verify_request_duration_seconds_bucket{route="${route}",le="${bucket}"} ${duration.buckets[i]}`);
      });
      lines.push(`feyo_verify_request_duration_seconds_bucket{route="${route}",le="+Inf"} ${duration.count}`);
      lines.push(`feyo_verify_request_duration_seconds_sum{route="${route}"} ${duration.sum.toFixed(6)}`);
      lines.push(`feyo_verify_request_duration_seconds_count{route="${route}"} ${duration.count}`);
    }
    return lines.join("\n") + "\n";
  }
}

type PreparedItem =
  | { ok: true; expected: ExpectedTestnetPayment }
  | { ok: false; body: Record<string, unknown> };

/** The same field validation as POST /v1/verify, shared by single and batch. */
function prepareItem(fields: Record<string, unknown>): PreparedItem {
  const extra = Object.keys(fields).find((key) => !ALLOWED_FIELDS.includes(key));
  if (extra) return { ok: false, body: { error: "unknown_field", field: extra } };
  const asset = fields.asset as Record<string, unknown> | undefined;
  if (typeof asset !== "object" || asset === null || (asset.type !== "native" && asset.type !== "issued") || Object.keys(asset).length !== (asset.type === "native" ? 1 : 3) || Object.keys(asset).some((key) => !["type", "code", "issuer"].includes(key))) {
    return { ok: false, body: { error: "invalid_asset" } };
  }
  for (const [name, value] of [["transactionHash", fields.transactionHash], ["source", fields.source], ["destination", fields.destination], ["amount", fields.amount]] as const) {
    if (typeof value !== "string") return { ok: false, body: { error: "field_must_be_a_string", field: name } };
  }
  if (asset.type === "issued" && (typeof asset.code !== "string" || typeof asset.issuer !== "string")) {
    return { ok: false, body: { error: "invalid_asset" } };
  }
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
  if (!prepared.ok) return { ok: false, body: { status: "invalid_request", issues: prepared.issues } };
  return { ok: true, expected: prepared.expected };
}

export function createVerifyServer(options: VerifyServerOptions = {}): Server {
  const maxBody = options.maxBodyBytes ?? 4096;
  const maxBatchBody = options.maxBatchBodyBytes ?? 65_536;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const rate = options.ratePerMinute ?? 30;
  const now = options.now ?? Date.now;
  const verify = options.verify ?? ((expected) => verifyTestnetPaymentWithTimeout(expected, { timeoutMs }));
  const metrics = new Metrics();
  const batchConcurrency = Math.min(Math.max(Math.trunc(options.batchConcurrency ?? 5), 1), MAX_BATCH_ITEMS);
  const batchTimeoutMs = options.batchTimeoutMs ?? 30_000;
  const seen = new Map<string, number[]>();

  const allow = (client: string, cost = 1) => {
    const t = now();
    const recent = (seen.get(client) ?? []).filter((at) => t - at < 60_000);
    const ok = recent.length < rate;
    if (ok) for (let i = 0; i < cost; i += 1) recent.push(t);
    seen.set(client, recent);
    return ok;
  };

  async function checkOne(expected: ExpectedTestnetPayment): Promise<{ status: number; body: Record<string, unknown> }> {
    try {
      return mapResult(await verify(expected));
    } catch {
      return { status: 503, body: { status: "unavailable", message: "The check could not be completed." } };
    }
  }

  async function handleBatch(request: IncomingMessage, response: ServerResponse) {
    if (!(request.headers["content-type"] ?? "").startsWith("application/json")) return send(response, 415, { error: "unsupported_media_type" });
    let text: string;
    try {
      text = await readBody(request, maxBatchBody);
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
    const extra = Object.keys(fields).find((key) => key !== "payments");
    if (extra) return send(response, 400, { error: "unknown_field", field: extra });
    if (!Array.isArray(fields.payments)) return send(response, 400, { error: "payments_must_be_an_array" });
    if (fields.payments.length === 0) return send(response, 400, { error: "payments_must_not_be_empty" });
    if (fields.payments.length > MAX_BATCH_ITEMS) return send(response, 400, { error: "too_many_payments", limit: MAX_BATCH_ITEMS });
    if (!allow(request.socket.remoteAddress ?? "unknown", fields.payments.length)) {
      return send(response, 429, { error: "rate_limited" }, { "Retry-After": "60" });
    }
    const items = fields.payments as unknown[];
    const results: Record<string, unknown>[] = new Array(items.length);
    const firstSeenAt = new Map<string, number>();
    const queue: number[] = [];
    const preparedItems = new Map<number, ExpectedTestnetPayment>();
    items.forEach((item, index) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        results[index] = { index, status: "invalid_request", error: "item_must_be_an_object" };
        metrics.result("invalid_request");
        return;
      }
      const prepared = prepareItem(item as Record<string, unknown>);
      if (!prepared.ok) {
        results[index] = { index, status: "invalid_request", ...prepared.body };
        metrics.result("invalid_request");
        return;
      }
      preparedItems.set(index, prepared.expected);
      const hash = (item as Record<string, unknown>).transactionHash;
      if (typeof hash === "string" && /^[0-9a-fA-F]{64}$/.test(hash)) {
        const key = hash.toLowerCase();
        const first = firstSeenAt.get(key);
        if (first !== undefined) {
          results[index] = { index, status: "duplicate", duplicateOf: first, message: "The same transaction appears earlier in this batch; it was not checked again." };
          metrics.result("duplicate");
          return;
        }
        firstSeenAt.set(key, index);
      }
      queue.push(index);
    });
    const deadline = Date.now() + batchTimeoutMs;
    let cursor = 0;
    async function worker() {
      while (cursor < queue.length) {
        const index = queue[cursor];
        cursor += 1;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          results[index] = { index, status: "could_not_check", message: "The batch time limit ran out before this payment was checked." };
          metrics.result("could_not_check");
          continue;
        }
        const prepared = { expected: preparedItems.get(index)! };
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), remaining); });
        const outcome = await Promise.race([checkOne(prepared.expected), timedOut]);
        if (timer) clearTimeout(timer);
        if (outcome === "timeout") {
          results[index] = { index, status: "could_not_check", message: "The batch time limit ran out while this payment was being checked." };
          metrics.result("could_not_check");
        } else {
          results[index] = { index, ...outcome.body };
          metrics.result(String(outcome.body.status));
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(batchConcurrency, queue.length) }, () => worker()));
    const summary: Record<string, number> = { total: items.length };
    for (const result of results) summary[String(result.status)] = (summary[String(result.status)] ?? 0) + 1;
    return send(response, 200, { status: "batch_complete", network: "testnet", results, summary });
  }

  return createServer(async (request, response) => {
    const started = Date.now();
    const path = (request.url ?? "").split("?")[0];
    const route = path === "/v1/health" ? "health" : path === "/v1/verify" ? "verify" : path === "/v1/verify/batch" ? "verify_batch" : path === "/metrics" ? "metrics" : "other";
    response.on("finish", () => metrics.request(route, response.statusCode, (Date.now() - started) / 1000));
    if (path === "/metrics" && options.metricsEnabled) {
      if (request.method !== "GET") return send(response, 405, { error: "method_not_allowed" }, { Allow: "GET" });
      const text = metrics.render();
      response.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
      return response.end(text);
    }
    if (path === "/v1/health") {
      if (request.method !== "GET") return send(response, 405, { error: "method_not_allowed" }, { Allow: "GET" });
      return send(response, 200, { status: "ok", network: "testnet" });
    }
    if (path === "/v1/verify/batch") {
      if (request.method !== "POST") return send(response, 405, { error: "method_not_allowed" }, { Allow: "POST" });
      return handleBatch(request, response);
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
    const prepared = prepareItem(body as Record<string, unknown>);
    if (!prepared.ok) {
      if (prepared.body.status === "invalid_request") metrics.result("invalid_request");
      return send(response, 400, prepared.body);
    }
    const mapped = await checkOne(prepared.expected);
    metrics.result(String(mapped.body.status));
    return send(response, mapped.status, mapped.body);
  });
}
