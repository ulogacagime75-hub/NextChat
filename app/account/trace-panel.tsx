"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { clearTrace, observeUI, readTrace, traceUI } from "./ui-trace";
import styles from "./view-recovery.module.scss";

export function AppMonitor() {
  useEffect(observeUI, []);
  return null;
}

// Show the current document's public build only on request. Never attach
// config values to stored events or infer the running build from a branch tip.
function localBuild() {
  try {
    const config = document.head.querySelector<HTMLMetaElement>(
      'meta[name="config"]',
    );
    const hash = JSON.parse(config?.content || "{}")?.commitHash;
    if (typeof hash === "string" && /^[0-9a-f]{40}$/.test(hash))
      return hash.slice(0, 7);
  } catch {
    // Invalid or missing metadata cannot interrupt recovery.
  }
  return "未知";
}

export function TracePanel() {
  const [build, setBuild] = useState("");
  const [text, setText] = useState("");
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) {
          setBuild(localBuild());
          setText(readTrace());
        }
      }}
    >
      <summary>本页故障诊断</summary>
      {build && <p>本页构建 {build}</p>}
      <p>
        只在本标签页保留最近 60
        个状态和相对耗时。不含聊天、账号或地址，不自动上传。
      </p>
      <p>方括号为状态之和。1 隐藏，2 禁用，4 遮挡，8 弹窗，16 离线。</p>
      <p>
        boot 表示页面启动，nav-reload 表示重新加载，discarded
        表示浏览器报告标签页曾被回收。guard 表示补做前台恢复。
      </p>
      <p>
        site、account、sync 分别对应站点、账号和同步。back 表示返回键事件，
        input-lag 表示输入响应较慢，stall 表示主线程任务至少持续了 1 秒。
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
    let seenReader = false;
    // Observe the shell only. A reader can become inert or transparent well
    // after a good first check, without a navigation or a viewport resize.
    // Never observe messages or poll layouts during normal scrolling.
    const watcher = new MutationObserver(() => schedule());
    const watch = (view: HTMLElement) => {
      for (
        let node: HTMLElement | null = view;
        node && node !== document.body;
        node = node.parentElement
      ) {
        watcher.observe(node, {
          attributeFilter: ["style", "class", "hidden", "inert"],
          childList: node !== view,
        });
      }
    };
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
        if (page === "chat" && (!seenReader || warning)) {
          traceUI("reader");
          seenReader = true;
        }
        setMissing(undefined);
        warning = false;
        watch(view);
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
      watcher.disconnect();
      clearTimeout(timer);
      start = performance.now();
      timer = setTimeout(check, 100);
    };
    schedule();
    window.addEventListener("nc-view-restored", schedule);
    window.addEventListener("pageshow", schedule);
    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("resume", schedule);
    return () => {
      watcher.disconnect();
      clearTimeout(timer);
      window.removeEventListener("nc-view-restored", schedule);
      window.removeEventListener("pageshow", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("resume", schedule);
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
  if (css.visibility !== "visible" || css.pointerEvents === "none")
    return false;
  if (view.checkVisibility) return view.checkVisibility({ checkOpacity: true });
  // Opacity is composited, not inherited. The reader's own opacity can be
  // 1 while an ancestor pane is completely transparent.
  for (let node: HTMLElement | null = view; node; node = node.parentElement) {
    if (getComputedStyle(node).opacity === "0") return false;
  }
  return true;
}
