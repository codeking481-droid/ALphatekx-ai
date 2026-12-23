import React from "react";

// One page crash must never white out the whole app. The sidebar and
// navigation stay alive; the failed page offers a clean retry.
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
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="mx-auto flex min-h-[40dvh] w-full max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-base font-semibold text-foreground">This page hit a problem.</p>
        <p className="text-sm text-muted-foreground">The rest of Biz is fine. Try again, or pick another page.</p>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:opacity-90"
        >
          Try again
        </button>
      </div>
    );
  }
}
