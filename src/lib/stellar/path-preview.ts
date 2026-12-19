import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { parsePaymentAmount } from "../payments/money";
import type { PaymentAsset } from "../payments/intent";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_HORIZON_URL, STELLAR_TESTNET_PASSPHRASE } from "./network";
import { paymentSignerError } from "./signers";
import { readTestnetSourceSequence } from "./source-sequence";
import { reviewStrictReceiveQuote, sameAsset, type ReviewedPathQuote } from "./path-quote";
import type { WalletProvider, WalletState } from "../../wallet/types";

type Rec = Record<string,unknown>;
function object(x: unknown): x is Rec { return !!x && typeof x === "object" && !Array.isArray(x); }
const integer = /^(0|[1-9]\d{0,18})$/;
const hash = (tx: Transaction) => Array.from(tx.hash(), byte => byte.toString(16).padStart(2,"0")).join("");
function asAsset(asset: PaymentAsset) {
  return asset.type === "native" ? Asset.native() : new Asset(asset.code, asset.issuer);
}
function networkAsset(input: Asset): PaymentAsset {
  return input.isNative() ? {type:"native",code:"XLM"} :
    {type:"issued",code:input.getCode(),issuer:input.getIssuer() || ""};
}
function assetBalance(data: Rec, asset: PaymentAsset): bigint | null {
  if (!Array.isArray(data.balances)) return null;
  const matches = data.balances.filter((line) => object(line) && (
    asset.type === "native" ? line.asset_type === "native" :
      line.asset_code === asset.code && line.asset_issuer === asset.issuer &&
      line.asset_type === (asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12")
  ));
  if (matches.length !== 1 || !object(matches[0])) return null;
  if (asset.type === "issued" && (matches[0].is_authorized === false ||
    matches[0].is_authorized_to_maintain_liabilities === true)) return null;
  const amount = parsePaymentAmount(matches[0].balance);
  // The parser intentionally disallows zero; a zero balance cannot cover any send.
  if (typeof matches[0].balance === "string" && /^0(?:\.0+)?$/.test(matches[0].balance)) return BigInt(0);
  return amount.ok ? amount.value.minorUnits : null;
}
async function getJson(path: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const response = await fetchImpl(STELLAR_TESTNET_HORIZON_URL + path, {
    method:"GET",headers:{Accept:"application/json"},
    cache:"no-store",redirect:"error",credentials:"omit",signal,
  });
  if (!response.ok) throw Error("Horizon did not return the required Testnet account or fee data.");
  const value:unknown = await response.json();
  if (!object(value)) throw Error("Malformed Horizon account or fee data.");
  return value;
}
export interface PathPreview {
  kind:"strict_receive_path";
  source:string;
  destination:string;
  quote:ReviewedPathQuote;
  unsignedXdr:string;
  feeStroops:string;
  sequence:string;
  sourceAccountSequence:string;
  minTime:string;
  maxTime:string;
  createdAt:number;
  signed:false;
  submitted:false;
}
export function decodeUnsignedPathXdr(xdr: unknown) {
  try {
    if (typeof xdr !== "string" || xdr.length > 20_000) return null;
    const decoded = TransactionBuilder.fromXDR(xdr, STELLAR_TESTNET_PASSPHRASE);
    if (!(decoded instanceof Transaction) || decoded.networkPassphrase !== STELLAR_TESTNET_PASSPHRASE ||
      decoded.signatures.length !== 0 || decoded.operations.length !== 1 ||
      decoded.memo.type !== "none" || !integer.test(decoded.fee) || !integer.test(decoded.sequence) ||
      !decoded.timeBounds || !integer.test(decoded.timeBounds.minTime) ||
      !integer.test(decoded.timeBounds.maxTime) ||
      BigInt(decoded.timeBounds.maxTime) <= BigInt(decoded.timeBounds.minTime) ||
      !isValidStellarPublicKey(decoded.source)) return null;
    const op = decoded.operations[0];
    if (op.type !== "pathPaymentStrictReceive" || op.source !== undefined ||
      !isValidStellarPublicKey(op.destination) || op.path.length > 5) return null;
    const send = parsePaymentAmount(op.sendMax), receive = parsePaymentAmount(op.destAmount);
    if (!send.ok || !receive.ok) return null;
    const sourceAsset = networkAsset(op.sendAsset), destinationAsset = networkAsset(op.destAsset);
    const intermediates = op.path.map(networkAsset);
    if (sourceAsset.type === "issued" && !isValidStellarPublicKey(sourceAsset.issuer)) return null;
    if (destinationAsset.type === "issued" && !isValidStellarPublicKey(destinationAsset.issuer)) return null;
    if (intermediates.some(a => a.type === "issued" && !isValidStellarPublicKey(a.issuer))) return null;
    return {transaction:decoded,source:decoded.source,destination:op.destination,
      sourceAsset,destinationAsset,path:intermediates,sendMax:send.value.value,
      destinationAmount:receive.value.value};
  } catch { return null; }
}
export function pathPreviewMatches(preview: PathPreview): boolean {
  const decoded = decodeUnsignedPathXdr(preview.unsignedXdr);
  return !!decoded && decoded.source === preview.source &&
    decoded.destination === preview.destination &&
    preview.kind === "strict_receive_path" &&
    preview.signed === false && preview.submitted === false &&
    decoded.transaction.networkPassphrase === STELLAR_TESTNET_PASSPHRASE &&
    sameAsset(decoded.sourceAsset,preview.quote.sourceAsset) &&
    sameAsset(decoded.destinationAsset,preview.quote.destinationAsset) &&
    decoded.sendMax === preview.quote.sendMax &&
    decoded.destinationAmount === preview.quote.destinationAmount &&
    decoded.path.length === preview.quote.path.length &&
    decoded.path.every((a,i) => sameAsset(a,preview.quote.path[i])) &&
    decoded.transaction.fee === preview.feeStroops &&
    decoded.transaction.sequence === preview.sequence &&
    decoded.transaction.timeBounds?.minTime === preview.minTime &&
    decoded.transaction.timeBounds?.maxTime === preview.maxTime &&
    reviewStrictReceiveQuote(preview.quote, preview.quote.slippageBps, preview.quote.quotedAt).ok &&
    preview.quote.expiresAt === preview.quote.quotedAt + 30_000 &&
    preview.createdAt >= preview.quote.quotedAt &&
    preview.createdAt < preview.quote.expiresAt &&
    preview.sourceAccountSequence !== undefined &&
    integer.test(preview.sourceAccountSequence) &&
    BigInt(preview.sourceAccountSequence)+BigInt(1) === BigInt(preview.sequence);
}

export async function buildUnsignedStrictReceivePath(
  source: string, destination: string, quote: ReviewedPathQuote,
  options:{fetchImpl?:typeof fetch;signal?:AbortSignal;now?:()=>number} = {},
):Promise<{ok:true;preview:PathPreview}|{ok:false;reason:string}> {
  const now = (options.now ?? Date.now)();
  const expected = reviewStrictReceiveQuote(quote, quote.slippageBps, now);
  if (!isValidStellarPublicKey(source) || !isValidStellarPublicKey(destination) ||
    source === destination || !expected.ok || expected.quote.sendMax !== quote.sendMax)
    return {ok:false,reason:"Invalid or expired strict-receive quote; get a fresh route."};
  if (quote.destinationAsset.type === "issued" &&
      (quote.destinationAsset.issuer === source || quote.destinationAsset.issuer === destination))
    return {ok:false,reason:"Issuer-account payments are outside this flow."};
  const controller = new AbortController();
  const stop = () => controller.abort();
  options.signal?.addEventListener("abort",stop,{once:true});
  if (options.signal?.aborted) stop();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const work = (async()=>{
      const fetchImpl = options.fetchImpl ?? fetch;
      const [payer,payee,fees] = await Promise.all([
        getJson("/accounts/"+source,fetchImpl,controller.signal),
        getJson("/accounts/"+destination,fetchImpl,controller.signal),
        getJson("/fee_stats",fetchImpl,controller.signal),
      ]);
      if (payer.account_id !== source || payee.account_id !== destination ||
        typeof payer.sequence !== "string" || !integer.test(payer.sequence) ||
        BigInt(payer.sequence) >= BigInt("9223372036854775806"))
        throw Error("Source or destination account data changed.");
      const signerError = paymentSignerError(payer,source);
      if (signerError) throw Error(signerError);
      if (object(payee.data) && payee.data["config.memo_required"] === "MQ==")
        throw Error("This destination requires a memo, which is not supported.");
      const base = object(fees.fee_charged) ? fees.fee_charged.p70 : undefined;
      if (typeof base !== "string" || !/^[1-9]\d*$/.test(base) ||
        typeof fees.last_ledger_base_fee !== "string" ||
        !/^[1-9]\d*$/.test(fees.last_ledger_base_fee))
        throw Error("Horizon fee statistics were not available.");
      const fee = [BigInt(100),BigInt(base),BigInt(fees.last_ledger_base_fee)]
        .reduce((x,y)=>x>y?x:y);
      if (fee>BigInt(100_000)) throw Error("Fee exceeds the Testnet safety ceiling.");
      const max = parsePaymentAmount(quote.sendMax);
      if (!max.ok) throw Error("Invalid maximum source debit.");
      const sourceBalance = assetBalance(payer,quote.sourceAsset);
      const nativeBalance = assetBalance(payer,{type:"native",code:"XLM"});
      if (sourceBalance === null || nativeBalance === null ||
        sourceBalance < max.value.minorUnits ||
        nativeBalance < fee + (quote.sourceAsset.type==="native" ? max.value.minorUnits : BigInt(0)))
        throw Error("Source account lacks the exact asset or sufficient balance.");
      if (quote.destinationAsset.type === "issued" && assetBalance(payee,quote.destinationAsset) === null)
        throw Error("Destination's exact issuer trustline is not available.");
      if ((options.now??Date.now)() + 1_000 >= quote.expiresAt)
        throw Error("The quote expired before the preview could be built.");
      const minTime = Math.floor(now/1000), maxTime = minTime + 300;
      const unsignedXdr = new TransactionBuilder(new Account(source,payer.sequence),{
        fee:String(fee),networkPassphrase:STELLAR_TESTNET_PASSPHRASE,
        timebounds:{minTime,maxTime},
      }).addOperation(Operation.pathPaymentStrictReceive({
        sendAsset:asAsset(quote.sourceAsset),sendMax:quote.sendMax,
        destination,destAsset:asAsset(quote.destinationAsset),
        destAmount:quote.destinationAmount,path:quote.path.map(asAsset),
      })).build().toXDR();
      const preview:PathPreview={kind:"strict_receive_path",source,destination,quote,
        unsignedXdr,feeStroops:String(fee),sequence:String(BigInt(payer.sequence)+BigInt(1)),
        sourceAccountSequence:payer.sequence,minTime:String(minTime),maxTime:String(maxTime),
        createdAt:now,signed:false,submitted:false};
      if (!pathPreviewMatches(preview)) throw Error("Decoded transaction mismatches the quoted payment.");
      return {ok:true as const,preview};
    })();
    const deadline = new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{controller.abort();reject(Error("Path preview deadline exceeded."));},10_000);
    });
    return await Promise.race([work,deadline]);
  } catch {
    return {ok:false,reason:"Cannot build a safe Testnet path preview; check balances, trustlines, quote expiry and Horizon."};
  } finally {
    if(timer)clearTimeout(timer);
    options.signal?.removeEventListener("abort",stop);
    controller.abort();
  }
}
function walletCurrent(provider:WalletProvider,getState:()=>WalletState,source:string) {
  const state=getState();
  return state.status==="connected" && state.account?.address===source &&
    state.account.network.network.toUpperCase()==="TESTNET" &&
    state.account.network.networkPassphrase===STELLAR_TESTNET_PASSPHRASE &&
    !!provider.signTransaction;
}
async function checkWallet(provider:WalletProvider,getState:()=>WalletState,source:string) {
  if (!walletCurrent(provider,getState,source))return false;
  try {
    const [connected,account,network]=await Promise.all([
      provider.isConnected(),provider.getAddress(),
      provider.getNetworkDetails?provider.getNetworkDetails():provider.getNetwork(),
    ]);
    return !connected.error&&connected.isConnected&&!account.error&&
      account.address===source&&!network.error&&network.network.toUpperCase()==="TESTNET"&&
      network.networkPassphrase===STELLAR_TESTNET_PASSPHRASE&&walletCurrent(provider,getState,source);
  }catch{return false;}
}
/** A separate wallet authorization path: only reviewed strict-receive XDR, never arbitrary XDR. */
export async function signReviewedPath(
  preview:PathPreview,provider:WalletProvider,getState:()=>WalletState,
  options:{approved:boolean;fetchImpl?:typeof fetch;now?:()=>number;signal?:AbortSignal},
):Promise<{ok:true;signedXdr:string;transactionHash:string}|{ok:false;reason:string}> {
  const now=(options.now??Date.now)();
  if (options.approved!==true || !pathPreviewMatches(preview) ||
    now>=preview.quote.expiresAt || now>=Number(preview.maxTime)*1000 ||
    !await checkWallet(provider,getState,preview.source) || options.signal?.aborted)
    return {ok:false,reason:"Review expired or wallet account/network changed; nothing was signed."};
  const current=await readTestnetSourceSequence(preview.source,{
    fetchImpl:options.fetchImpl,signal:options.signal,
  });
  if (!current.ok || current.sequence!==preview.sourceAccountSequence ||
    !await checkWallet(provider,getState,preview.source))
    return {ok:false,reason:"Cannot confirm account signing weight or source sequence; no signature requested."};
  try {
    const signed=await provider.signTransaction!(preview.unsignedXdr,{
      networkPassphrase:STELLAR_TESTNET_PASSPHRASE,address:preview.source,
    });
    if (signed.error || signed.signerAddress!==preview.source ||
      !signed.signedTxXdr || options.signal?.aborted ||
      !await checkWallet(provider,getState,preview.source))
      return {ok:false,reason:"Wallet rejected the path payment or its active account changed."};
    const tx=TransactionBuilder.fromXDR(signed.signedTxXdr,STELLAR_TESTNET_PASSPHRASE);
    const unsigned=decodeUnsignedPathXdr(preview.unsignedXdr)?.transaction;
    if (!(tx instanceof Transaction)||!unsigned||hash(tx)!==hash(unsigned)||
      tx.signatures.length!==1||
      !Keypair.fromPublicKey(preview.source).verify(tx.hash(),tx.signatures[0].signature))
      return {ok:false,reason:"Signed envelope did not match the reviewed strict-receive path."};
    const checked=await readTestnetSourceSequence(preview.source,{
      fetchImpl:options.fetchImpl,signal:options.signal,
    });
    if (!checked.ok || checked.sequence!==preview.sourceAccountSequence ||
      (options.now??Date.now)()>=preview.quote.expiresAt || options.signal?.aborted)
      return {ok:false,reason:"Sequence, quote or wallet context became stale during signing."};
    return {ok:true,signedXdr:signed.signedTxXdr,transactionHash:hash(tx)};
  } catch {
    return {ok:false,reason:"Wallet signing did not complete; nothing was submitted."};
  }
}
