"use client";

import { SavedAttemptWarning } from "./SavedAttemptWarning";

/** Shared body of the error pages. It receives no error object, so it cannot show one. */
export function ErrorNotice({ retry }: { retry: () => void }) {
  return <section className="workspace-card request-panel">
    <h1>Something went wrong</h1>
    <p role="alert">Feyo could not show this page. This does not tell you whether a payment succeeded or failed.</p>
    <SavedAttemptWarning />
    <p>“Try again” only loads the page again. It never signs or sends a payment.</p>
    <div className="error-actions">
      <button type="button" className="refresh-button" onClick={retry}>Try again</button>
      {/* Full page loads, so a broken client state is not carried over. */}
      <a href="/app">Open workspace</a>
      <a href="/app/status">Check Stellar service status</a>
    </div>
  </section>;
}
