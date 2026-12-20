import { useMemo, useRef, useState } from "react";
import { previewPages } from "../account/version-preview";
import styles from "./chat.module.scss";

// Bound synchronous Markdown work. Only the displayed slice is plain text.
// The message, clipboard action, editor, sync and backups keep the full input.
export const richTextLimit = 16384;

type ReaderProps = {
  content: string;
  initialPage?: number;
  initialOffset?: number;
  initialRaw?: boolean;
  onPageChange?: (page: number, offset: number, raw: boolean) => void;
  onDoubleClickCapture?: React.MouseEventHandler<HTMLDivElement>;
  fontSize?: number;
  fontFamily?: string;
};

export function LongMessage(props: ReaderProps) {
  const { content } = props;
  const pages = useMemo(() => previewPages([{ content }]), [content]);
  const [page, setPage] = useState(() => {
    if (props.initialOffset === undefined) return Math.max(0, props.initialPage ?? 0);
    const index = pages.findIndex(([part]) => part.end > props.initialOffset!);
    return index === -1 ? pages.length - 1 : index;
  });
  const last = pages.length - 1;
  const current = Math.min(page, last);
  const part = pages[current][0];
  const root = useRef<HTMLDivElement>(null);
  function move(next: number) {
    if (document.body.inert || document.hidden) return;
    setPage(next);
    props.onPageChange?.(next, pages[next][0].start, true);
    root.current?.scrollIntoView({ block: "start" });
  }
  return (
    <div
      className={styles["long-message"]}
      ref={root}
      data-reader-page={current}
      data-reader-offset={part.start}
      data-reader-raw="1"
    >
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
      <div
        dir="auto"
        data-block-offset={part.start}
        onDoubleClickCapture={props.onDoubleClickCapture}
        style={{ fontSize: props.fontSize, fontFamily: props.fontFamily }}
      >
        {content.slice(part.start, part.end)}
      </div>
    </div>
  );
}
