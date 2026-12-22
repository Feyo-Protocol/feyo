import { isVerifiedPathEvidence } from "../../lib/stellar/path-attempt";
import { explorerUrl } from "./status-model";
import { SensitiveAmount } from "@/components/privacy/SensitiveAmount";
export function VerifiedPathReceipt({ evidence }: {evidence:unknown}) {
  if (!isVerifiedPathEvidence(evidence)) return null;
  const name = (asset: typeof evidence.sourceAsset) => asset.type === "native" ? "XLM" : `${asset.code} · ${asset.issuer}`;
  return <section className="verified-receipt" aria-label="Verified Testnet path payment receipt" data-testid="verified-path-receipt">
    <h4>Verified Testnet path payment record</h4><p>Independently matched to the exact signed transaction and successful path operation on Testnet Horizon.</p>
    <dl className="verified-receipt__details">
      <div><dt>Actual source debit</dt><dd><SensitiveAmount value={evidence.sendAmount} unit={name(evidence.sourceAsset)} /></dd></div>
      <div><dt>Reviewed maximum debit</dt><dd><SensitiveAmount value={evidence.sendMax} unit={name(evidence.sourceAsset)} /></dd></div>
      <div><dt>Exact amount received</dt><dd><SensitiveAmount value={evidence.receivedAmount} unit={name(evidence.destinationAsset)} /></dd></div>
      <div><dt>Source</dt><dd><code>{evidence.source}</code></dd></div><div><dt>Destination</dt><dd><code>{evidence.destination}</code></dd></div>
      <div><dt>Transaction hash</dt><dd><code>{evidence.transactionHash}</code></dd></div><div><dt>Operation</dt><dd>{evidence.operationId}</dd></div>
      <div><dt>Ledger</dt><dd>{evidence.ledger} · {evidence.ledgerClosedAt}</dd></div><div><dt>Verified at</dt><dd>{evidence.verifiedAt}</dd></div>
    </dl>
    <p>Addresses and hashes are public and linkable. This is Testnet evidence, not proof of goods, fiat or Mainnet delivery. Copied data needs a fresh ledger check.</p>
    <a href={explorerUrl(evidence.transactionHash,"testnet") ?? undefined} target="_blank" rel="noopener noreferrer">Open public Testnet ledger record</a>
  </section>;
}
