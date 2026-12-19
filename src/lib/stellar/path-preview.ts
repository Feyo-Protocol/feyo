import { Account, Asset, Keypair, Operation, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { parsePaymentAmount } from "../payments/money";
import type { PaymentAsset } from "../payments/intent";
import { isValidStellarPublicKey } from "./address";
import { STELLAR_TESTNET_PASSPHRASE } from "./network";
import { readPathReadiness } from "./path-readiness";
import { withDeadline } from "../async/bounded";
import { readTestnetSourceSequence } from "./source-sequence";
import { reviewStrictReceiveQuote, sameAsset, type ReviewedPathQuote } from "./path-quote";
import type { WalletProvider, WalletState } from "../../wallet/types";

const integer = /^(0|[1-9]\d{0,18})$/;
const hash = (tx: Transaction) => Array.from(tx.hash(), byte => byte.toString(16).padStart(2,"0")).join("");
function asAsset(asset: PaymentAsset) {
  return asset.type === "native" ? Asset.native() : new Asset(asset.code, asset.issuer);
}
function networkAsset(input: Asset): PaymentAsset {
  return input.isNative() ? {type:"native",code:"XLM"} :
    {type:"issued",code:input.getCode(),issuer:input.getIssuer() || ""};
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
      BigInt(decoded.fee) < BigInt(100) || BigInt(decoded.fee) > BigInt(100_000) ||
      !decoded.timeBounds || !integer.test(decoded.timeBounds.minTime) ||
      !integer.test(decoded.timeBounds.maxTime) ||
      BigInt(decoded.timeBounds.maxTime) <= BigInt(decoded.timeBounds.minTime) ||
      BigInt(decoded.timeBounds.maxTime) - BigInt(decoded.timeBounds.minTime) > BigInt(900) ||
      !Number.isSafeInteger(Number(decoded.timeBounds.maxTime)) ||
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
  const reviewed = reviewStrictReceiveQuote(preview.quote, preview.quote.slippageBps, preview.quote.quotedAt);
  return !!decoded && reviewed.ok && reviewed.quote.sendMax === preview.quote.sendMax && decoded.source === preview.source &&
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
    preview.quote.expiresAt === preview.quote.quotedAt + 30_000 &&
    preview.createdAt >= preview.quote.quotedAt &&
    preview.createdAt < preview.quote.expiresAt &&
    preview.sourceAccountSequence !== undefined &&
    integer.test(preview.sourceAccountSequence) &&
    BigInt(preview.sourceAccountSequence)+BigInt(1) === BigInt(preview.sequence);
}

export async function buildUnsignedStrictReceivePath(
  source: string, destination: string, quote: ReviewedPathQuote,
  options:{fetchImpl?:typeof fetch;signal?:AbortSignal;now?:()=>number;timeoutMs?:number} = {},
):Promise<{ok:true;preview:PathPreview}|{ok:false;reason:string}> {
  const now = (options.now ?? Date.now)();
  const expected = reviewStrictReceiveQuote(quote, quote.slippageBps, now);
  if (!isValidStellarPublicKey(source) || !isValidStellarPublicKey(destination) ||
    source === destination || !expected.ok || expected.quote.sendMax !== quote.sendMax)
    return {ok:false,reason:"Invalid or expired strict-receive quote; get a fresh route."};
  if (quote.destinationAsset.type === "issued" &&
      (quote.destinationAsset.issuer === source || quote.destinationAsset.issuer === destination))
    return {ok:false,reason:"Issuer-account payments are outside this flow."};
  try {
    return await withDeadline(async signal => {
      const ready = await readPathReadiness(source, destination, quote, { ...options, signal });
      const payer = { sequence: ready.sequence };
      const fee = ready.fee;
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
    }, options);
  } catch {
    return {ok:false,reason:"Cannot build a safe Testnet path preview; check balances, trustlines, quote expiry and Horizon."};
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
