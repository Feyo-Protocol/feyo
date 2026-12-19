import { stroopsToDecimal } from "../../src/lib/stellar/rpc-accounts";
import { parsePaymentAmount } from "../../src/lib/payments/money";
import type { ExpectedTestnetPayment, TestnetPaymentVerificationResult } from "../../src/lib/stellar/payment-verification";

/**
 * Order logic of the demo shop. The SERVER decides whether an order is paid, by checking the Testnet
 * ledger with the verifier. Nothing the browser says ("I paid") is ever believed: the browser can only
 * send a transaction hash and a source address, and the server checks them.
 *
 * Request links carry no order number, so each order gets a slightly different amount (the price plus
 * a few stroops, which are 0.0000001 each) and one transaction can pay for only one order. This is a
 * demo for Stellar Testnet, no real value.
 */

export type OrderState = "waiting" | "checking" | "paid" | "expired" | "problem";

export interface Order {
  id: string;
  productId: string;
  /** Exact amount text this order must receive, unique among open orders. */
  amount: string;
  state: OrderState;
  expiresAt: number;
  paidHash?: string;
  message?: string;
}

export const PRODUCTS: Readonly<Record<string, { name: string; price: string }>> = {
  mug: { name: "Feyo mug", price: "10" },
  shirt: { name: "Feyo shirt", price: "25" },
};

export interface ShopDeps {
  destination: string;
  verify(expected: ExpectedTestnetPayment): Promise<TestnetPaymentVerificationResult>;
  now?: () => number;
  orderTtlMs?: number;
}

export type SubmitResult = { ok: true; order: Order } | { ok: false; reason: "unknown_order" | "not_waiting" | "hash_already_used" | "invalid_hash"; order?: Order };

export function createShop(deps: ShopDeps) {
  const now = deps.now ?? Date.now;
  const ttl = deps.orderTtlMs ?? 15 * 60_000;
  const orders = new Map<string, Order>();
  const usedHashes = new Set<string>();
  let counter = 0;

  function refresh(order: Order): Order {
    if ((order.state === "waiting" || order.state === "problem") && now() > order.expiresAt) order.state = "expired";
    return order;
  }

  return {
    createOrder(productId: string): Order | null {
      const product = PRODUCTS[productId];
      const price = product ? parsePaymentAmount(product.price) : null;
      if (!price || !price.ok) return null;
      counter += 1;
      const order: Order = { id: `order-${counter}`, productId, amount: stroopsToDecimal(price.value.minorUnits + BigInt(counter)), state: "waiting", expiresAt: now() + ttl };
      orders.set(order.id, order);
      return { ...order };
    },
    getOrder(id: string): Order | null {
      const order = orders.get(id);
      return order ? { ...refresh(order) } : null;
    },
    /** The only way an order becomes paid: the verifier says this exact payment is on the ledger. */
    async submitPayment(orderId: string, transactionHash: string, source: string): Promise<SubmitResult> {
      const order = orders.get(orderId);
      if (!order) return { ok: false, reason: "unknown_order" };
      refresh(order);
      if (order.state !== "waiting") return { ok: false, reason: "not_waiting", order: { ...order } };
      const hash = transactionHash.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(hash)) return { ok: false, reason: "invalid_hash", order: { ...order } };
      // Reserved before the check, so two requests cannot both use the same transaction.
      if (usedHashes.has(hash)) return { ok: false, reason: "hash_already_used", order: { ...order } };
      usedHashes.add(hash);
      order.state = "checking";
      const amount = parsePaymentAmount(order.amount);
      if (!amount.ok) throw new Error("order amount is always valid");
      let result: TestnetPaymentVerificationResult;
      try {
        result = await deps.verify({ network: "testnet", transactionHash: hash, source, destination: deps.destination, amountStroops: amount.value.minorUnits, asset: { type: "native", code: "XLM" } });
      } catch {
        result = { status: "unavailable", network: "testnet", stage: "transaction", message: "The check could not be completed." };
      }
      if (result.status === "verified") {
        order.state = "paid";
        order.paidHash = hash;
        order.message = "Paid: the server saw this exact payment on Stellar Testnet.";
      } else {
        usedHashes.delete(hash);
        // Not found or unreachable may still resolve; a failed or different payment is a problem.
        const retryable = result.status === "not_found" || result.status === "unavailable";
        order.state = retryable ? "waiting" : "problem";
        order.message = retryable ? "Could not confirm this payment yet. Try again in a moment." : "This transaction is not the payment for this order.";
      }
      return { ok: true, order: { ...order } };
    },
  };
}
