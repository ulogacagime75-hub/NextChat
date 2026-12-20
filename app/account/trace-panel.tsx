"use client";
import { useEffect, useState } from "react";
import { clearTrace, observeUI, readTrace, traceUI } from "./ui-trace";

export function AppMonitor() {
  useEffect(observeUI, []);
  return null;
}

export function TracePanel() {
  const [text, setText] = useState("");
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) setText(readTrace());
      }}
    >
      <summary>本页故障诊断</summary>
      <p>
        只在本标签页保留最近 60
        个状态和相对耗时。不含聊天、账号或地址，不自动上传。
      </p>
      <p>方括号为状态之和。1 隐藏，2 禁用，4 验证，8 弹窗，16 离线。</p>
      <pre
        dir="ltr"
        style={{
          maxHeight: "22dvh",
          overflow: "auto",
          whiteSpace: "pre-wrap",
          userSelect: "text",
        }}
      >
        {text || "暂无记录"}
      </pre>
      <button type="button" onClick={() => setText(readTrace())}>
        刷新记录
      </button>
      <button
        type="button"
        onClick={() => {
          clearTrace();
          setText("");
        }}
      >
        清空记录
      </button>
    </details>
  );
}

export function RouteMonitor({ page }: { page: "chat" | "list" | "other" }) {
  useEffect(() => {
    traceUI(page);
    if (page !== "chat") return;
    let frame = 0;
    const start = performance.now();
    const check = () => {
      if (document.hidden || document.body.inert) {
        traceUI("blocked");
        return;
      }
      if (document.querySelector("[data-nc-reader]")) {
        traceUI("reader");
        return;
      }
      if (performance.now() - start > 3000) {
        traceUI("missing");
        return;
      }
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [page]);
  return null;
}
