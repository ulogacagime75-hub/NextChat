"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { clearTrace, observeUI, readTrace, traceUI } from "./ui-trace";
import styles from "./view-recovery.module.scss";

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
      <p>
        site 表示站点访问检查，guard 表示补做前台恢复，discarded
        表示浏览器报告标签页曾被回收。
      </p>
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
  const [missing, setMissing] = useState<typeof page>();
  useEffect(() => {
    traceUI(page);
    if (page === "other") return;
    // Check the intended surface after navigation and restoration, even
    // when React has reused the route. Don't inspect chat text or replay taps.
    const selector = page === "list" ? "[data-nc-sidebar]" : "[data-nc-reader]";
    let timer: ReturnType<typeof setTimeout>;
    let start = performance.now();
    let warning = false;
    const check = () => {
      clearTimeout(timer);
      if (document.hidden || document.body.inert) {
        traceUI("blocked");
        return;
      }
      const view = document.querySelector<HTMLElement>(selector);
      if (
        view &&
        (usable(view) ||
          (view.closest("[data-nc-shallow]") &&
            document.activeElement?.matches("textarea")))
      ) {
        if (page === "chat") traceUI("reader");
        setMissing(undefined);
        warning = false;
        return;
      }
      if (!warning && performance.now() - start >= 3500) {
        warning = true;
        traceUI("missing");
        setMissing(page);
      }
      timer = setTimeout(check, warning ? 1500 : 250);
    };
    const schedule = () => {
      clearTimeout(timer);
      start = performance.now();
      timer = setTimeout(check, 100);
    };
    schedule();
    window.addEventListener("nc-view-restored", schedule);
    window.addEventListener("pageshow", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("nc-view-restored", schedule);
      window.removeEventListener("pageshow", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [page]);
  // The single-pane list intentionally makes the chat column inert.
  // Keep this safe action outside that column, still under the account gate.
  if (missing !== page || page === "other") return null;
  return createPortal(
    <aside className={styles.recovery} role="status">
      <span>页面暂时没有显示。</span>
      {page === "chat" && <a href="#/">返回会话列表</a>}
      <button
        type="button"
        onClick={() => {
          window.dispatchEvent(new Event("nc-save-draft"));
          window.location.reload();
        }}
      >
        重新加载页面
      </button>
    </aside>,
    document.body,
  );
}

function usable(view: HTMLElement) {
  const bounds = view.getBoundingClientRect();
  if (
    !bounds.width ||
    !bounds.height ||
    bounds.right <= 0 ||
    bounds.bottom <= 0 ||
    bounds.left >= window.innerWidth ||
    bounds.top >= window.innerHeight ||
    view.closest("[inert]")
  )
    return false;
  const css = getComputedStyle(view);
  return (
    css.visibility === "visible" &&
    css.opacity !== "0" &&
    css.pointerEvents !== "none"
  );
}
