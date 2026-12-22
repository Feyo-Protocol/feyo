import { appendFile } from "node:fs/promises";
import { createTestnetHorizonVerificationClient, prepareTestnetPaymentVerification, verifyTestnetPaymentWithTimeout } from "../../src/lib/stellar/payment-verification";
import { fetchTestnetAccountBalances } from "../../src/lib/stellar/account-balances";
import { parsePaymentAmount } from "../../src/lib/payments/money";
import { isValidStellarPublicKey } from "../../src/lib/stellar/address";

type Status = "verified" | "mismatched" | "not_found" | "unavailable" | "invalid";
type Inputs = { mode: string; hash: string; source: string; destination: string; amount: string; asset: string; assetCode: string; issuer: string; wait: string; failUnavailable: string };
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function check(input: Inputs, fetchImpl?: typeof fetch): Promise<Status> {
  if (input.failUnavailable !== "true" && input.failUnavailable !== "false") return "invalid";
  if (input.asset !== "native" && input.asset !== "issued") return "invalid";
  if (input.asset === "native" && (input.assetCode || input.issuer)) return "invalid";
  if (input.asset === "issued" && (!/^[A-Za-z0-9]{1,12}$/.test(input.assetCode) ||
      input.assetCode.toUpperCase() === "XLM" || !isValidStellarPublicKey(input.issuer))) return "invalid";
  if (input.mode === "balance") {
    const minimum = parsePaymentAmount(input.amount);
    if (!minimum.ok || (input.asset === "native" && (input.issuer || input.assetCode))) return "invalid";
    const result = await fetchTestnetAccountBalances(input.destination, { timeoutMs: 10_000, fetchImpl });
    if (!result.ok) return result.error.code === "unfunded_account" ? "not_found" : result.error.code === "invalid_address" ? "invalid" : "unavailable";
    if (result.value.observation?.provider !== "Horizon") return "unavailable";
    const match = result.value.balances.find(b => input.asset === "native" ? b.kind === "native" :
      b.kind === "issued" && b.code === input.assetCode && b.issuer === input.issuer);
    if (!match) return "mismatched";
    if (match.balance === "0" || /^0\.0+$/.test(match.balance)) return "mismatched";
    const balance = parsePaymentAmount(match.balance);
    if (!balance.ok) return "unavailable";
    return balance.value.minorUnits >= minimum.value.minorUnits ? "verified" : "mismatched";
  }
  if (input.mode !== "payment" || !/^(?:0|[1-9]\d{0,2})$/.test(input.wait)) return "invalid";
  const seconds = Number(input.wait);
  if (seconds > 120) return "invalid";
  const prepared = prepareTestnetPaymentVerification({
    transactionHash: input.hash, source: input.source, destination: input.destination,
    amount: input.amount, assetType: input.asset, assetCode: input.assetCode, issuer: input.issuer,
  });
  if (!prepared.ok) return "invalid";
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    // A nonzero wait is a total deadline, including each network lookup.
    const timeoutMs = seconds === 0 ? 10_000 : Math.max(1, Math.min(10_000, deadline - Date.now()));
    const result = await verifyTestnetPaymentWithTimeout(prepared.expected, { timeoutMs, client: createTestnetHorizonVerificationClient({ fetchImpl }) });
    if (result.status === "verified") return "verified";
    if (result.status === "mismatched" || result.status === "failed") return "mismatched";
    if (result.status === "invalid_request") return "invalid";
    if (result.status !== "not_found") return "unavailable";
    if (Date.now() >= deadline) return "not_found";
    await delay(Math.min(2000, Math.max(0, deadline - Date.now())));
  }
}

export async function main(): Promise<void> {
  const input: Inputs = {
    mode: process.env.INPUT_MODE ?? "", hash: process.env.INPUT_HASH ?? "", source: process.env.INPUT_SOURCE ?? "",
    destination: process.env.INPUT_DESTINATION ?? "", amount: process.env.INPUT_AMOUNT ?? "",
    asset: process.env.INPUT_ASSET ?? "", assetCode: process.env.INPUT_ASSET_CODE ?? "", issuer: process.env.INPUT_ISSUER ?? "",
    wait: process.env.INPUT_WAIT_SECONDS ?? "0", failUnavailable: process.env.INPUT_FAIL_UNAVAILABLE ?? "true",
  };
  let status: Status;
  try { status = await check(input); } catch { status = "unavailable"; }
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "status=" + status + "\nverified=" + String(status === "verified") + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, "### Feyo Testnet check\n\nStatus: **" + status + "**. This action does not send payments.\n");
  console.log("Feyo Testnet check: " + status);
  if (status !== "verified" && !(status === "unavailable" && input.failUnavailable === "false")) process.exitCode = 1;
}
if (require.main === module) void main().catch(() => { console.error("Feyo check could not complete."); process.exitCode = 1; });
