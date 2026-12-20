import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createCheckoutLink } from "../../packages/checkout/index";
import {
  createTestnetHorizonVerificationClient,
  verifyTestnetPaymentWithTimeout,
  type ExpectedTestnetPayment,
  type TestnetPaymentVerificationResult,
} from "../../src/lib/stellar/payment-verification";
import { createShop, PRODUCTS, type Order, type ShopDeps } from "./orders";

const DEFAULT_MAX_BODY_BYTES = 4096;
const DEFAULT_VERIFY_TIMEOUT_MS = 10_000;
const FEYO_REQUEST_PAGE_URL = "https://feyo-silk.vercel.app/app/requests";
const ALLOWED_CREATE_FIELDS = ["productId", "price"];
const ALLOWED_PAYMENT_FIELDS = ["transactionHash", "source"];
const COMMON_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const CLIENT_SCRIPT = `
document.querySelectorAll("[data-create-order]").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    const message = form.querySelector("[data-form-message]");
    button.disabled = true;
    message.textContent = "Creating your Testnet order…";
    try {
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productId: form.dataset.productId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "The order could not be created.");
      window.location.assign(result.checkoutUrl);
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : "The order could not be created.";
      button.disabled = false;
    }
  });
});

document.querySelectorAll("[data-payment-form]").forEach((form) => {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    const state = document.querySelector("[data-order-state]");
    const message = document.querySelector("[data-order-message]");
    button.disabled = true;
    state.textContent = "Checking transaction on Testnet";
    message.textContent = "The server is checking the exact hash against the public Testnet ledger…";
    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionHash: form.elements.transactionHash.value,
          source: form.elements.source.value,
        }),
      });
      const result = await response.json();
      if (result.order) {
        state.textContent = stateLabel(result.order.state);
        message.textContent = result.order.message || {
          invalid_hash: "Enter a valid 64-character transaction hash.",
          hash_already_used: "This transaction hash has already been used for another order.",
          not_waiting: "This order is no longer waiting for payment.",
        }[result.reason] || "";
        if (result.order.state === "paid") {
          window.location.assign("/orders/" + encodeURIComponent(result.order.id));
          return;
        }
      } else {
        message.textContent = result.message || "The payment check could not be completed.";
      }
      button.disabled = false;
    } catch {
      state.textContent = "Waiting for payment";
      message.textContent = "The response was interrupted. Reload the order page to check its server-side state.";
      button.disabled = false;
    }
  });
});

function stateLabel(state) {
  return {
    waiting: "Waiting for payment",
    checking: "Checking transaction on Testnet",
    paid: "Paid · verified on Testnet",
    expired: "Order expired",
    problem: "Payment did not match this order",
  }[state] || "Order state unavailable";
}
`;

export interface DemoShopServerOptions {
  destination: string;
  pageUrl?: string;
  verify?: ShopDeps["verify"];
  maxBodyBytes?: number;
}

class BodyTooLarge extends Error {}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    ...COMMON_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  response.end(text);
}

function sendHtml(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, {
    ...COMMON_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
  });
  response.end(html);
}

function sendScript(response: ServerResponse): void {
  response.writeHead(200, {
    ...COMMON_HEADERS,
    "Content-Type": "text/javascript; charset=utf-8",
    "Content-Length": Buffer.byteLength(CLIENT_SCRIPT),
  });
  response.end(CLIENT_SCRIPT);
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) {
        reject(new BodyTooLarge());
        return;
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

async function readJsonObject(
  request: IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  if (!(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
    return { ok: false, status: 415, error: "unsupported_media_type" };
  }
  let text: string;
  try {
    text = await readBody(request, maxBytes);
  } catch (error) {
    return {
      ok: false,
      status: error instanceof BodyTooLarge ? 413 : 400,
      error: error instanceof BodyTooLarge ? "body_too_large" : "unreadable_body",
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, status: 400, error: "body_must_be_an_object" };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

function rejectUnknownFields(value: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(value).find((key) => !allowed.includes(key)) ?? null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

function stateLabel(state: Order["state"]): string {
  switch (state) {
    case "waiting": return "Waiting for payment";
    case "checking": return "Checking transaction on Testnet";
    case "paid": return "Paid · verified on Testnet";
    case "expired": return "Order expired";
    case "problem": return "Payment did not match this order";
  }
}

function layout(title: string, content: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · Feyo demo shop</title>
  <script src="/shop.js" defer></script>
</head>
<body>
  <header><a href="/">Feyo demo shop</a><p>Stellar Testnet, no real value.</p></header>
  <main>${content}</main>
</body>
</html>`;
}

function productListPage(): string {
  const products = Object.entries(PRODUCTS).map(([id, product]) => `<li>
  <h2><a href="/products/${escapeHtml(id)}">${escapeHtml(product.name)}</a></h2>
  <p>Price: ${escapeHtml(product.price)} XLM</p>
  <form data-create-order data-product-id="${escapeHtml(id)}">
    <button type="submit">Checkout</button>
    <p data-form-message role="status"></p>
  </form>
</li>`).join("\n");
  return layout("Products", `<h1>Products</h1><ul>${products}</ul>`);
}

function productPage(productId: string): string | null {
  const product = PRODUCTS[productId];
  if (!product) return null;
  return layout(product.name, `<h1>${escapeHtml(product.name)}</h1>
<p>Price: ${escapeHtml(product.price)} XLM</p>
<p>The server sets the order price. Stellar Testnet, no real value.</p>
<form data-create-order data-product-id="${escapeHtml(productId)}">
  <button type="submit">Create Testnet order</button>
  <p data-form-message role="status"></p>
</form>`);
}

function checkoutPage(order: Order, requestUrl: string): string {
  const product = PRODUCTS[order.productId];
  const state = stateLabel(order.state);
  const paymentForm = order.state === "waiting" ? `<form data-payment-form action="/api/orders/${escapeHtml(order.id)}/payment">
  <label>Transaction hash
    <input name="transactionHash" type="text" inputmode="text" autocomplete="off" minlength="64" maxlength="64" required>
  </label>
  <label>Source public address
    <input name="source" type="text" autocomplete="off" required>
  </label>
  <button type="submit">Check payment on Testnet</button>
</form>` : "";
  return layout(`Checkout ${order.id}`, `<h1>Checkout</h1>
<p>Order ${escapeHtml(order.id)} · ${escapeHtml(product.name)}</p>
<p>Exact amount: ${escapeHtml(order.amount)} XLM</p>
<p>Order state: <strong data-order-state>${escapeHtml(state)}</strong></p>
<p data-order-message role="status">${escapeHtml(order.message ?? "Open the request, review its details, and pay with your own Testnet wallet.")}</p>
<p><a href="${escapeHtml(requestUrl)}" rel="noopener">Open Feyo payment request</a></p>
${paymentForm}
<p>Only the server can confirm payment. Never enter a secret key or recovery phrase here.</p>
<p><a href="/orders/${escapeHtml(order.id)}">View order status</a></p>`);
}

function orderPage(order: Order): string {
  const product = PRODUCTS[order.productId];
  const paidHash = order.paidHash
    ? `<p>Verified Testnet transaction: <code>${escapeHtml(order.paidHash)}</code></p>`
    : "";
  const checkout = order.state === "waiting"
    ? `<p><a href="/checkout/${escapeHtml(order.id)}">Continue checkout</a></p>`
    : "";
  return layout(`Order ${order.id}`, `<h1>Order status</h1>
<p>Order ${escapeHtml(order.id)} · ${escapeHtml(product.name)}</p>
<p>Exact amount: ${escapeHtml(order.amount)} XLM</p>
<p>Order state: <strong data-order-state>${escapeHtml(stateLabel(order.state))}</strong></p>
<p data-order-message role="status">${escapeHtml(order.message ?? "This order is waiting for a Testnet payment.")}</p>
${paidHash}${checkout}
<p>Stellar Testnet, no real value.</p>`);
}

function publicUrl(pageUrl: string, path: string): string {
  return new URL(path, pageUrl).toString();
}

export function createDemoShopServer(options: DemoShopServerOptions) {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
    throw new Error("Demo shop request-body limit must be a positive safe integer.");
  }
  const pageUrl = options.pageUrl ?? "http://localhost:3000";
  const checkoutProbe = createCheckoutLink(pageUrl, options.destination, "1");
  if (!checkoutProbe.ok) throw new Error(`Invalid demo shop checkout configuration: ${checkoutProbe.message}`);
  const verify = options.verify ?? ((expected: ExpectedTestnetPayment): Promise<TestnetPaymentVerificationResult> =>
    verifyTestnetPaymentWithTimeout(expected, {
      client: createTestnetHorizonVerificationClient(),
      timeoutMs: DEFAULT_VERIFY_TIMEOUT_MS,
    }));
  const shop = createShop({ destination: options.destination, verify });

  function getOrderDetails(id: string): { order: Order; requestUrl: string } | null {
    const order = shop.getOrder(id);
    if (!order) return null;
    const product = PRODUCTS[order.productId];
    if (!product) throw new Error("Stored demo shop order references an unknown product.");
    const request = createCheckoutLink(FEYO_REQUEST_PAGE_URL, options.destination, order.amount);
    if (!request.ok) throw new Error(`Could not create the Testnet checkout request: ${request.message}`);
    return {
      order,
      requestUrl: request.url,
    };
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    if (path === "/shop.js") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      return sendScript(response);
    }
    if (path === "/health") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      return sendJson(response, 200, { status: "ok", network: "testnet" });
    }
    if (path === "/" || path === "/products") {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      return sendHtml(response, 200, productListPage());
    }
    const productMatch = /^\/products\/([a-z0-9-]+)$/.exec(path);
    if (productMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      const page = productPage(productMatch[1]);
      return page ? sendHtml(response, 200, page) : sendJson(response, 404, { error: "unknown_product" });
    }
    if (path === "/api/orders") {
      if (request.method !== "POST") return sendJson(response, 405, { error: "method_not_allowed" });
      const parsed = await readJsonObject(request, maxBodyBytes);
      if (!parsed.ok) return sendJson(response, parsed.status, { error: parsed.error });
      const extra = rejectUnknownFields(parsed.value, ALLOWED_CREATE_FIELDS);
      if (extra) return sendJson(response, 400, { error: "unknown_field", field: extra });
      if (typeof parsed.value.productId !== "string") return sendJson(response, 400, { error: "product_id_must_be_a_string" });
      const order = shop.createOrder(parsed.value.productId);
      if (!order) return sendJson(response, 400, { error: "unknown_product" });
      const details = getOrderDetails(order.id);
      if (!details) return sendJson(response, 500, { error: "order_creation_failed" });
      return sendJson(response, 201, { order: details.order, checkoutUrl: publicUrl(pageUrl, `/checkout/${order.id}`) });
    }
    const apiOrderMatch = /^\/api\/orders\/(order-[1-9][0-9]*)$/.exec(path);
    if (apiOrderMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      const details = getOrderDetails(apiOrderMatch[1]);
      return details ? sendJson(response, 200, { order: details.order }) : sendJson(response, 404, { error: "unknown_order" });
    }
    const paymentMatch = /^\/api\/orders\/(order-[1-9][0-9]*)\/payment$/.exec(path);
    if (paymentMatch) {
      if (request.method !== "POST") return sendJson(response, 405, { error: "method_not_allowed" });
      const parsed = await readJsonObject(request, maxBodyBytes);
      if (!parsed.ok) return sendJson(response, parsed.status, { error: parsed.error });
      const extra = rejectUnknownFields(parsed.value, ALLOWED_PAYMENT_FIELDS);
      if (extra) return sendJson(response, 400, { error: "unknown_field", field: extra });
      if (typeof parsed.value.transactionHash !== "string" || typeof parsed.value.source !== "string") {
        return sendJson(response, 400, { error: "transaction_hash_and_source_must_be_strings" });
      }
      const result = await shop.submitPayment(paymentMatch[1], parsed.value.transactionHash, parsed.value.source);
      if (result.ok) return sendJson(response, 200, { order: result.order });
      const status = result.reason === "unknown_order" ? 404 : result.reason === "invalid_hash" ? 400 : 409;
      return sendJson(response, status, result);
    }
    const checkoutMatch = /^\/checkout\/(order-[1-9][0-9]*)$/.exec(path);
    if (checkoutMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      const details = getOrderDetails(checkoutMatch[1]);
      return details ? sendHtml(response, 200, checkoutPage(details.order, details.requestUrl)) : sendJson(response, 404, { error: "unknown_order" });
    }
    const orderMatch = /^\/orders\/(order-[1-9][0-9]*)$/.exec(path);
    if (orderMatch) {
      if (request.method !== "GET") return sendJson(response, 405, { error: "method_not_allowed" });
      const details = getOrderDetails(orderMatch[1]);
      return details ? sendHtml(response, 200, orderPage(details.order)) : sendJson(response, 404, { error: "unknown_order" });
    }
    return sendJson(response, 404, { error: "not_found" });
  }

  return createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) sendJson(response, 500, { error: "internal_error" });
      else response.destroy();
    });
  });
}
