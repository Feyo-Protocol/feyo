import { withDeadline, limitedJson } from "../async/bounded";
import { MAX_STROOPS, parsePaymentAmount } from "../payments/money";
import type { PaymentAsset } from "../payments/intent";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL } from "./network";
import { paymentSignerError } from "./signers";
import type { ReviewedPathQuote } from "./path-quote";
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function units(value: unknown): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(value)) throw Error("Malformed balance or liability");
  const [whole, fraction = ""] = value.split(".");
  const number = BigInt(whole) * BigInt(10_000_000) + BigInt(fraction.padEnd(7, "0"));
  if (number > MAX_STROOPS) throw Error("Balance exceeds protocol limit");
  return number;
}
function line(body: Record<string, unknown>, asset: PaymentAsset): Record<string, unknown> {
  if (!Array.isArray(body.balances)) throw Error("Missing balances");
  const rows = body.balances.filter(value => object(value) && (asset.type === "native" ? value.asset_type === "native" :
    value.asset_type === (asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12") && value.asset_code === asset.code && value.asset_issuer === asset.issuer));
  if (rows.length !== 1 || !object(rows[0])) throw Error("Exact asset trustline unavailable");
  if (asset.type === "issued" && (rows[0].is_authorized !== true || rows[0].is_authorized_to_maintain_liabilities === true)) throw Error("Trustline not fully authorized");
  return rows[0];
}
/** Reused at preview and immediately before broadcasting the original signed envelope. */
export async function readPathReadiness(source: string, destination: string, quote: ReviewedPathQuote,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ sequence: string; fee: string }> {
  return withDeadline(async signal => {
    if (!isValidStellarPublicKey(source) || !isValidStellarPublicKey(destination) || source === destination ||
        [quote.sourceAsset, quote.destinationAsset].some(a => a.type === "issued" && (!isValidStellarPublicKey(a.issuer) || a.issuer === source || a.issuer === destination))) throw Error("Unsupported source/destination/issuer");
    const urls = ["/accounts/" + source, "/accounts/" + destination, "/fee_stats", "/ledgers?order=desc&limit=1"];
    const [payer, payee, fees, ledgers] = await Promise.all(urls.map(async path => {
      const response = await (options.fetchImpl ?? fetch)(STELLAR_TESTNET_HORIZON_URL + path, { method: "GET", redirect: "error", credentials: "omit", cache: "no-store", signal });
      if (!response.ok) throw Error("Testnet account, fee or reserve lookup unavailable");
      return limitedJson(response, signal);
    }));
    if (!object(payer) || payer.account_id !== source || !object(payee) || payee.account_id !== destination ||
        typeof payer.sequence !== "string" || !/^(?:0|[1-9]\d{0,18})$/.test(payer.sequence) || BigInt(payer.sequence) >= BigInt("9223372036854775807")) throw Error("Account identity or sequence changed");
    const signer = paymentSignerError(payer, source); if (signer) throw Error(signer);
    if (payee.data !== undefined && !object(payee.data)) throw Error("Malformed recipient memo policy");
    const memo = object(payee.data) ? payee.data["config.memo_required"] : undefined;
    if (memo !== undefined && typeof memo !== "string") throw Error("Malformed recipient memo policy");
    if (memo === "MQ==") throw Error("Recipient requires a memo; path payments here do not support memos");
    if (!object(fees) || !object(fees.fee_charged) || typeof fees.last_ledger_base_fee !== "string" || typeof fees.fee_charged.p70 !== "string" ||
        !/^[1-9]\d{0,9}$/.test(fees.last_ledger_base_fee) || !/^[1-9]\d{0,9}$/.test(fees.fee_charged.p70)) throw Error("Invalid fee evidence");
    const fee = [BigInt(100), BigInt(fees.last_ledger_base_fee), BigInt(fees.fee_charged.p70)].reduce((a,b) => a > b ? a : b);
    if (fee > BigInt(100_000)) throw Error("Fee exceeds reviewed safety ceiling");
    const counters = [payer.subentry_count, payer.num_sponsoring, payer.num_sponsored];
    if (!counters.every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 0xffff_ffff)) throw Error("Malformed reserve counters");
    const ledger = object(ledgers) && object(ledgers._embedded) && Array.isArray(ledgers._embedded.records) ? ledgers._embedded.records[0] : null;
    const reserve = object(ledger) ? ledger.base_reserve_in_stroops : null;
    if (!((typeof reserve === "number" && Number.isSafeInteger(reserve)) || (typeof reserve === "string" && /^[1-9]\d{0,9}$/.test(reserve))) || BigInt(reserve) <= BigInt(0) || BigInt(reserve) > BigInt(0xffff_ffff)) throw Error("Malformed ledger reserve");
    const count = BigInt(2) + BigInt(counters[0] as number) + BigInt(counters[1] as number) - BigInt(counters[2] as number);
    if (count < BigInt(0)) throw Error("Malformed sponsored reserve");
    const send = parsePaymentAmount(quote.sendMax), receive = parsePaymentAmount(quote.destinationAmount);
    if (!send.ok || !receive.ok) throw Error("Invalid exact path amount");
    const native = line(payer, { type: "native", code: "XLM" });
    if (units(native.balance) - units(native.selling_liabilities) - count * BigInt(reserve) < fee + (quote.sourceAsset.type === "native" ? send.value.minorUnits : BigInt(0))) throw Error("Insufficient XLM after minimum reserve, liabilities and fee");
    if (quote.sourceAsset.type === "issued") {
      const held = line(payer, quote.sourceAsset);
      if (units(held.balance) - units(held.selling_liabilities) < send.value.minorUnits) throw Error("Insufficient exact source asset after liabilities");
    }
    if (quote.destinationAsset.type === "issued") {
      const recipient = line(payee, quote.destinationAsset);
      if (units(recipient.limit) - units(recipient.balance) - units(recipient.buying_liabilities) < receive.value.minorUnits) throw Error("Recipient trustline lacks receive capacity");
    }
    return { sequence: payer.sequence, fee: fee.toString() };
  }, options);
}
