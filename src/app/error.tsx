"use client";

import { useState } from "react";
import { ErrorFallbackView } from "@/components/reliability/ErrorFallbackView";
import { detectSavedTestnetAttempt } from "@/lib/reliability/saved-attempts";

export default function GlobalRouteError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [savedAttempt] = useState(() => detectSavedTestnetAttempt());

  return (
    <main className="px-6 py-12">
      <ErrorFallbackView
        title="Something went wrong while rendering this page"
        description="Feyo hit an unexpected display error. No transaction was signed or submitted automatically."
        savedAttempt={savedAttempt}
        onRetry={() => reset()}
      />
    </main>
  );
}
