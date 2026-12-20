"use client";

import { Component, type ReactNode } from "react";
import { detectSavedTestnetAttempt } from "../../lib/reliability/saved-attempts";
import { ErrorFallbackView } from "./ErrorFallbackView";

export interface PanelErrorBoundaryProps {
  panelName: string;
  children: ReactNode;
  storage?: Pick<Storage, "length" | "key"> | null;
}

interface PanelErrorBoundaryState {
  hasError: boolean;
}

/**
 * Isolates rendering errors to a single workspace panel so other panels keep working.
 * Never logs or displays error stacks, wallet addresses, or XDR payloads.
 */
export class PanelErrorBoundary extends Component<PanelErrorBoundaryProps, PanelErrorBoundaryState> {
  public constructor(props: PanelErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  public static getDerivedStateFromError(): PanelErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(): void {
    // Deliberately avoid logging raw error details, addresses, or XDR in production.
  }

  private handleReset = (): void => {
    this.setState({ hasError: false });
  };

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const savedAttempt = detectSavedTestnetAttempt(this.props.storage);
    return (
      <ErrorFallbackView
        title={`The ${this.props.panelName} panel could not be displayed`}
        description="Other workspace panels remain available. Resetting this panel reloads the display only and never repeats a payment."
        savedAttempt={savedAttempt}
        onRetry={this.handleReset}
        compact
        showHomeLink={false}
      />
    );
  }
}
