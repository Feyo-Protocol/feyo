"use client";

import { useState } from "react";
import { ErrorFallbackView } from "@/components/reliability/ErrorFallbackView";
import { detectSavedTestnetAttempt } from "@/lib/reliability/saved-attempts";

export default function WorkspaceError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [savedAttempt] = useState(() => detectSavedTestnetAttempt());

  return (
    <main className="px-6 py-12">
      <ErrorFallbackView
        title="The Testnet workspace encountered an unexpected error"
        description="Resetting reloads the workspace display only and never repeats a payment submission."
        savedAttempt={savedAttempt}
        onRetry={() => reset()}
        showHomeLink={false}
      />
    </main>
  );
}
