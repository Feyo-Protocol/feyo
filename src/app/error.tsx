"use client";

import { ErrorNotice } from "@/components/reliability/ErrorNotice";

// The `error` prop is not used: it may hold an address, XDR or a stack trace.
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <main className="workspace-shell"><ErrorNotice retry={retry} /></main>;
}
