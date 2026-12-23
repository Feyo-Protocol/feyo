"use client";

import { Component, type ReactNode } from "react";
import { SavedAttemptWarning } from "./SavedAttemptWarning";

interface Props { title: string; children: ReactNode }
interface State { failed: boolean }

/**
 * Keeps a crash inside one panel. "Reload panel" only mounts the panel again: panels never sign or
 * submit on mount, so it cannot repeat a submission. The caught error is deliberately not kept.
 */
export class PanelBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="workspace-card panel-error" aria-label={`${this.props.title} error`}>
      <div role="alert">
        <h2>{this.props.title} stopped working</h2>
        <p>The rest of the page still works. Reloading this panel never signs or sends a payment.</p>
      </div>
      <SavedAttemptWarning />
      <button type="button" className="refresh-button" onClick={() => this.setState({ failed: false })}>Reload panel</button>
    </section>;
  }
}
