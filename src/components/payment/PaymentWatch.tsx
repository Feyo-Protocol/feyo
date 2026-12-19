"use client";
import { useEffect, useState } from "react";
import { createPaymentWatcher } from "@/lib/stellar/payment-watcher";
import { fetchIncomingPayments, classifyPaymentRecord, type IncomingPayment } from "@/lib/stellar/incoming-payments";
import { STELLAR_TESTNET_HORIZON_URL } from "@/lib/stellar/network";

/** One leader per connected account; stream messages only trigger independently parsed reads. */
export function PaymentWatch({ account, onPayments }: { account: string; onPayments: (payments: IncomingPayment[]) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState("stopped");
  const [notices, setNotices] = useState("Notifications are optional; updates also appear on this page.");
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const key = `feyo.incoming.testnet.${account}`;
    if (!navigator.locks || typeof BroadcastChannel === "undefined") {
      queueMicrotask(() => setState("Watching requires Web Locks and BroadcastChannel in this browser."));
      return () => controller.abort();
    }
    const channel = new BroadcastChannel(key);
    let checkpoint: string | undefined;
    let leading = false;
    const accept = (payments: IncomingPayment[]) => { if (!controller.signal.aborted) onPayments(payments); };
    channel.onmessage = ({ data }) => {
      if (!data || typeof data !== "object") return;
      if (data.kind === "hello" && leading && checkpoint) channel.postMessage({ kind: "checkpoint", id: checkpoint });
      if (data.kind === "checkpoint" && typeof data.id === "string" && /^[0-9]{1,20}$/.test(data.id)) checkpoint = data.id;
      if (data.kind === "payments" && Array.isArray(data.payments)) {
        const checked: IncomingPayment[] = [];
        for (const p of data.payments.slice(0, 1000)) {
          if (!p || typeof p !== "object") continue;
          const row = classifyPaymentRecord({ id: p.operationId, paging_token: p.pagingToken, transaction_hash: p.transactionHash, type: "payment", transaction_successful: true, from: p.from, to: p.to, amount: p.amount, created_at: p.createdAt, asset_type: p.asset?.type === "native" ? "native" : (p.asset?.code?.length <= 4 ? "credit_alphanum4" : "credit_alphanum12"), ...(p.asset?.type === "issued" ? { asset_code: p.asset.code, asset_issuer: p.asset.issuer } : {}) }, account);
          if (row.kind === "payment") checked.push(row.payment);
        }
        accept(checked);
      }
    };
    channel.postMessage({ kind: "hello" });
    queueMicrotask(() => setState("Waiting for the watching tab"));
    void navigator.locks.request(key, { signal: controller.signal }, async () => {
      if (controller.signal.aborted) return;
      leading = true;
      setState("checking slowly");
      let stream: EventSource | null = null;
      const watcher = createPaymentWatcher({
        initialCheckpoint: checkpoint,
        read: cursor => fetchIncomingPayments(account, { cursor, limit: 200, signal: controller.signal }),
        onCheckpoint: id => { checkpoint = id; channel.postMessage({ kind: "checkpoint", id }); },
        onNewPayments: payments => {
          accept(payments);
          for (let start = 0; start < payments.length; start += 1000) channel.postMessage({ kind: "payments", payments: payments.slice(start, start + 1000) });
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            try { new Notification("New Testnet payment received", { body: "Open Feyo to inspect the incoming payment. Test assets have no real value." }); } catch {}
          }
        },
      });
      watcher.start();
      if (typeof EventSource !== "undefined") {
        stream = new EventSource(`${STELLAR_TESTNET_HORIZON_URL}/accounts/${account}/payments?cursor=now&order=asc`);
        stream.onopen = () => { if (!controller.signal.aborted) setState("live"); };
        stream.onmessage = () => watcher.refresh();
        stream.onerror = () => { if (!controller.signal.aborted) setState("checking slowly"); };
      }
      await new Promise<void>(resolve => controller.signal.addEventListener("abort", () => resolve(), { once: true }));
      watcher.stop(); stream?.close(); leading = false;
    }).catch(() => { if (!controller.signal.aborted) setState("Watching unavailable; stopped"); });
    return () => { controller.abort(); channel.close(); };
  }, [account, enabled, onPayments]);
  function toggle() {
    if (enabled) { setEnabled(false); setState("stopped"); return; }
    setEnabled(true);
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      void Notification.requestPermission().then(permission => setNotices(permission === "granted" ? "Notifications enabled. No addresses appear in notifications." : "Notifications denied. Updates still appear on this page."), () => setNotices("Notifications unavailable. Updates still appear on this page."));
    }
  }
  return <div><button type="button" aria-pressed={enabled} onClick={toggle}>{enabled ? "Stop watching payments" : "Watch incoming payments"}</button><p role="status">Connection: {state}. {notices}</p></div>;
}
