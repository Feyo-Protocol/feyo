"use client";

import "./globals.css";
import "./app/workspace.css";
import { ErrorNotice } from "@/components/reliability/ErrorNotice";

/** Replaces the root layout when the layout itself fails, so it brings its own document and styles. */
export default function GlobalErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <html lang="en"><body><title>Something went wrong | Feyo</title><main className="workspace-shell"><ErrorNotice retry={retry} /></main></body></html>;
}
