import React from "react";
import { PoweredByAlphatekx } from "@/components/Brand";
import { reloadOnceForChunk } from "@/lib/resilience";

// One page crash must never white out the whole app. The sidebar and
// navigation stay alive; the failed page offers a clean retry, a full
// reload (fresh deploy), or a way home. Navigating resets the boundary.
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error("Biz page error:", error);
    reloadOnceForChunk(error);
  }

  componentDidUpdate(previousProps) {
    if (this.state.failed && previousProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto flex min-h-[40dvh] w-full max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
        <PoweredByAlphatekx />
        <p className="text-base font-semibold text-foreground">This page hit a problem — Biz kept your place.</p>
        <p className="text-sm text-muted-foreground">
          Your chats and work are saved. Try again, reload Biz for the newest version, or go home.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" onClick={() => this.setState({ failed: false })} className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:opacity-90">
            Try again
          </button>
          <button type="button" onClick={() => window.location.reload()} className="rounded-full border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-accent">
            Reload Biz
          </button>
          <a href="/" className="rounded-full border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-accent">
            Go home
          </a>
        </div>
      </div>
    );
  }
}
