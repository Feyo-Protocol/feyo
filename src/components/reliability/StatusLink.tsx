import Link from "next/link";

/** Opens in a new tab so unsaved form details and session drafts are kept. */
export function StatusLink() {
  return <Link className="status-link" href="/app/status" target="_blank" prefetch={false}>Check Stellar service status (opens in a new tab)</Link>;
}
