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
    v: "1",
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
  return "#" + params.toString();
}

export function parseReceiptFragment(fragment: string) {
  // Every field uses URL-safe ASCII. Reject escaped aliases and parser recovery.
  if (
    fragment.length > 512 ||
    !/^#[a-z]+=[a-zA-Z0-9.]+(?:&[a-z]+=[a-zA-Z0-9.]+)*$/.test(fragment)
  )
    return null;
  const params = new URLSearchParams(fragment.slice(1));
  const assetType = params.get("asset");
  if (
    params.get("v") !== "1" ||
    (assetType !== "issued" && assetType !== "native")
  )
    return null;
  const fields = ["v", "hash", "source", "destination", "amount", "asset"];
  if (assetType === "issued") fields.push("code", "issuer");
  if (
    params.size !== fields.length ||
    !fields.every((name) => params.has(name))
  )
    return null;
  const amount = params.get("amount")!;
  const prepared = prepareTestnetPaymentVerification({
    transactionHash: params.get("hash")!,
    source: params.get("source")!,
    destination: params.get("destination")!,
    amount,
    assetType,
    assetCode: params.get("code") ?? "",
    issuer: params.get("issuer") ?? "",
  });
  return prepared.ok ? { expected: prepared.expected, amount } : null;
}
