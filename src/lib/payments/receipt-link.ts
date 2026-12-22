import {
  isVerifiedTestnetReceipt,
  type VerifiedTestnetReceipt,
} from "./receipt";
import { prepareTestnetPaymentVerification } from "../stellar/payment-verification";

export function receiptFragment(receipt: VerifiedTestnetReceipt) {
  // Version 1 public links encode classic payments only.
  if (!isVerifiedTestnetReceipt(receipt) || receipt.operationType === "create_account") return null;
  const { transactionHash, source, destination, amount, asset } = receipt;
  const params = new URLSearchParams({
    v: receipt.memo === null ? "1" : "2",
    hash: transactionHash,
    source,
    destination,
    amount,
    asset: asset.type,
  });
  if (asset.type === "issued") {
    params.set("code", asset.code);
    params.set("issuer", asset.issuer);
  }
  if (receipt.memo !== null) {
    params.set("memo_type", receipt.memo.type);
    params.set("memo", receipt.memo.value);
  }
  return "#" + params.toString();
}

export function parseReceiptFragment(fragment: string) {
  if (fragment.length > 1024 || !/^#[a-z_]+=[^&#]*(?:&[a-z_]+=[^&#]*)*$/.test(fragment))
    return null;
  const params = new URLSearchParams(fragment.slice(1));
  const assetType = params.get("asset");
  if (
    (params.get("v") !== "1" && params.get("v") !== "2") ||
    (assetType !== "issued" && assetType !== "native")
  )
    return null;
  const fields = ["v", "hash", "source", "destination", "amount", "asset"];
  if (assetType === "issued") fields.push("code", "issuer");
  if (params.get("v") === "2") fields.push("memo_type", "memo");
  if (
    params.size !== fields.length ||
    !fields.every((name) => params.has(name))
  )
    return null;
  const amount = params.get("amount")!;
  const memoType = params.get("memo_type");
  const memoValue = params.get("memo");
  if (params.get("v") === "2" && memoType !== "text" && memoType !== "id") return null;
  const prepared = prepareTestnetPaymentVerification({
    transactionHash: params.get("hash")!,
    source: params.get("source")!,
    destination: params.get("destination")!,
    amount,
    assetType,
    assetCode: params.get("code") ?? "",
    issuer: params.get("issuer") ?? "",
    ...(params.get("v") === "2" ? { memo: { type: memoType!, value: memoValue! } as import("./memo").PaymentMemo } : {}),
  });
  return prepared.ok ? { expected: prepared.expected, amount } : null;
}
