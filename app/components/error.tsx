"use client";
import React from "react";
import { TracePanel } from "../account/trace-panel";
import { traceUI } from "../account/ui-trace";

// Never expose exception strings: parser failures can include message text.
export function Recovery({ retry }: { retry?: () => void }) {
  return (
    <div
      role="alert"
      className="error"
      style={{ padding: 20, overflow: "auto" }}
    >
      <h3>暂时无法显示这个页面</h3>
      <p>可以返回会话列表，或重试加载。无需清除浏览器数据。</p>
      {retry && (
        <button type="button" onClick={retry}>
          重试显示
        </button>
      )}{" "}
      <a href="#/" onClick={() => retry?.()}>
        返回会话列表
      </a>
      <TracePanel />
      <button
        type="button"
        onClick={() => {
          window.dispatchEvent(new Event("nc-save-draft"));
          window.location.reload();
        }}
      >
        重新加载页面
      </button>
    </div>
  );
}

export class ErrorBoundary extends React.Component<
  React.PropsWithChildren,
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    traceUI("render");
  }
  render() {
    return this.state.failed ? (
      <Recovery retry={() => this.setState({ failed: false })} />
    ) : (
      this.props.children
    );
  }
}
