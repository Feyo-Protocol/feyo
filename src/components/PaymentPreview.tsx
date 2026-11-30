/**
 * Static picture of the real `/app` review flow, using sample Testnet values.
 * Every state shown here exists in the deployed workspace; nothing is
 * processed by this component.
 */
export function PaymentPreview() {
  return (
    <div className="payment-preview" aria-label="Example of the Feyo Testnet workspace review screen">
      <div className="preview-topbar">
        <div className="preview-dots" aria-hidden="true"><span /><span /><span /></div>
        <span className="preview-label">feyo-silk.vercel.app/app</span>
        <span className="preview-status"><i aria-hidden="true" /> Stellar Testnet</span>
      </div>
      <div className="preview-body">
        <div className="preview-main">
          <div className="preview-heading-row">
            <div><span className="preview-kicker">Unsigned preview · XLM</span><h3>Review the transaction</h3></div>
            <span className="preview-date">Not signed · Not submitted</span>
          </div>
          <div className="preview-balance-card">
            <div>
              <span className="preview-kicker">Decoded from unsigned XDR</span>
              <strong>1.5<span className="preview-cents"> XLM</span></strong>
              <span className="preview-positive">15000000 stroops · exact, no floating point</span>
            </div>
            <div className="preview-orbit" aria-hidden="true"><span /></div>
          </div>
          <div className="preview-mini-grid">
            <div className="preview-mini-card"><span className="preview-kicker">Fee</span><strong>100</strong><span>stroops</span></div>
            <div className="preview-mini-card"><span className="preview-kicker">Expires</span><strong>5 min</strong><span>time bounds</span></div>
            <div className="preview-mini-card"><span className="preview-kicker">Signatures</span><strong>0</strong><span>unsigned</span></div>
          </div>
          <div className="preview-activity">
            <div className="preview-activity-title"><span>Checks before any signature</span><span>Read only</span></div>
            <div className="activity-row"><span className="activity-icon activity-icon-muted">✓</span><span><b>Recipient account found</b><small>Testnet Horizon · funded destination</small></span><em className="verified">Ready</em></div>
            <div className="activity-row"><span className="activity-icon">◷</span><span><b>Explicit review required</b><small>Wallet signing is a separate milestone</small></span><em>Review</em></div>
          </div>
        </div>
      </div>
      <p className="preview-disclaimer">Sample Testnet values from the live workspace. Feyo does not sign or submit transactions.</p>
    </div>
  );
}
