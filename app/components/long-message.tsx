import { useMemo, useRef, useState } from "react";
import { previewPages } from "../account/version-preview";
import styles from "./chat.module.scss";

// Bound synchronous Markdown work. Only the displayed slice is plain text.
// The message, clipboard action, editor, sync and backups keep the full input.
export const richTextLimit = 16384;

export function LongMessage({ content }: { content: string }) {
  const pages = useMemo(() => previewPages([{ content }]), [content]);
  const [page, setPage] = useState(0);
  const last = pages.length - 1;
  const current = Math.min(page, last);
  const part = pages[current][0];
  const root = useRef<HTMLDivElement>(null);
  function move(next: number) {
    if (document.body.inert || document.hidden) return;
    setPage(next);
    root.current?.scrollIntoView({ block: "start" });
  }
  return (
    <div className={styles["long-message"]} ref={root}>
      <nav aria-label="长消息翻页">
        <span aria-live="polite">
          原文 {current + 1} / {pages.length}
        </span>
        <button type="button" disabled={!current} onClick={() => move(0)}>
          首页
        </button>
        <button
          type="button"
          disabled={!current}
          onClick={() => move(current - 1)}
        >
          上页
        </button>
        <button
          type="button"
          disabled={current === last}
          onClick={() => move(current + 1)}
        >
          下页
        </button>
        <button
          type="button"
          disabled={current === last}
          onClick={() => move(last)}
        >
          末页
        </button>
      </nav>
      <div dir="auto">{content.slice(part.start, part.end)}</div>
    </div>
  );
}
