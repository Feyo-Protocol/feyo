import { csvText } from "./csv";

/**
 * Turns the amounts entered for a group into ordinary batch CSV text. Nothing is checked here on
 * purpose: `parsePaymentBatchCsv` checks the text exactly as it checks an uploaded file.
 */
export function groupBatchCsv(rows: readonly { address: string; amount: string }[], asset: string): string {
  return csvText([["recipient", "amount", "asset"], ...rows.map((row) => [row.address, row.amount, asset])]);
}
