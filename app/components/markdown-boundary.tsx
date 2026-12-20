import React from "react";
import { traceUI } from "../account/ui-trace";

// A broken plugin, malformed block or unavailable chunk must not take
// down the conversation. Render only the original text for this fragment.
export class MarkdownBoundary extends React.Component<
  { children: React.ReactNode; fallback: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    traceUI("fallback");
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
