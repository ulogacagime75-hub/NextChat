import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { traceUI } from "../account/ui-trace";
import { MarkdownBoundary } from "./markdown-boundary";
import { previewPages } from "../account/version-preview";
import { indexReader, type ReaderPart, type ReaderPage } from "./reader-pages";
import styles from "./chat.module.scss";

export { richTextLimit } from "./reader-pages";
type Renderer = typeof import("./reader-format").default;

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

type Definitions = ReturnType<typeof indexReader>["definitions"];

const Block = React.memo(function Block({
  text,
  part,
  definitions,
  Format,
}: {
  text: string;
  part: ReaderPart;
  definitions: Definitions;
  Format?: Renderer;
}) {
  const source = text.slice(part.start, part.end);
  if (!source.trim()) return null;
  const fallback = <div className={styles["reader-text"]}>{source}</div>;
  return (
    <div data-block-offset={part.start}>
      {Format && !part.literal ? (
        <MarkdownBoundary fallback={fallback}>
          <Format text={text} part={part} definitions={definitions} />
        </MarkdownBoundary>
      ) : (
        fallback
      )}
    </div>
  );
});

// Share one observer per mounted page. Keep the original text in place
// until each block approaches the viewport. Unmounting drops all block
// trees, offsets and observers. No global cache retains conversation data.
const FormattedPage = React.memo(function FormattedPage({
  text,
  page,
  definitions,
}: {
  text: string;
  page: ReaderPage;
  definitions: Definitions;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [renderer, setRenderer] = useState<Renderer>();
  const [visible, setVisible] = useState<Set<number> | null>(() =>
    typeof IntersectionObserver === "undefined" ? null : new Set(),
  );
  // A module that failed to load offline must not remain rejected for the
  // rest of this browser session. Keep the exact source, then retry online.
  const needed = visible === null || visible.size > 0;
  useEffect(() => {
    if (!needed) return;
    let active = true;
    function load() {
      import("./reader-format")
        .then(({ default: Format }) => {
          if (active) setRenderer(() => Format);
        })
        .catch(() => {
          if (!active) return;
          traceUI("fallback");
          window.addEventListener("online", load, { once: true });
        });
    }
    load();
    return () => {
      active = false;
      window.removeEventListener("online", load);
    };
  }, [needed]);
  useEffect(() => {
    if (!node.current || typeof IntersectionObserver === "undefined") return;
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active) return;
        const offsets = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => {
            observer.unobserve(entry.target);
            return Number((entry.target as HTMLElement).dataset.blockOffset);
          });
        if (offsets.length)
          setVisible((previous) => new Set([...(previous ?? []), ...offsets]));
      },
      { rootMargin: "480px" },
    );
    for (const child of node.current.children) observer.observe(child);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [page]);
  return (
    <div ref={node}>
      {!text.slice(page.start, page.end).trim() && (
        <span>本页仅含空白字符</span>
      )}
      {page.parts.map((part) => (
        <Block
          key={part.start}
          text={text}
          part={part}
          definitions={definitions}
          Format={
            visible === null || visible.has(part.start) ? renderer : undefined
          }
        />
      ))}
    </div>
  );
});

function locate(pages: ReaderPage[], offset: number) {
  const index = pages.findIndex((part) => part.end > offset);
  return index === -1 ? pages.length - 1 : index;
}

export function LongMessage(props: ReaderProps) {
  const { content } = props;
  const { pages: formatted, definitions } = useMemo(
    () => indexReader(content),
    [content],
  );
  const original = useMemo(() => {
    const raw: ReaderPage[] = previewPages([{ content }]).map(([part]) => ({
      ...part,
      parts: [part],
    }));
    return raw.length ? raw : [{ start: 0, end: 0, parts: [] }];
  }, [content]);
  const [raw, setRaw] = useState(props.initialRaw ?? false);
  const pages = raw ? original : formatted;
  const [page, setPage] = useState(() =>
    props.initialOffset === undefined
      ? Math.max(0, props.initialPage ?? 0)
      : locate(pages, props.initialOffset),
  );
  const last = pages.length - 1;
  const current = Math.min(page, last);
  const part = pages[current];
  const root = useRef<HTMLDivElement>(null);
  // A raw page can contain multiple formatted pages. Preserve the anchor
  // through a round trip unless the reader actually advances the page.
  const anchor = useRef(props.initialOffset ?? part.start);
  const navigated = useRef(false);
  useLayoutEffect(() => {
    if (navigated.current) root.current?.scrollIntoView?.({ block: "start" });
    navigated.current = false;
  }, [current, raw]);
  function move(next: number, useRaw = raw) {
    if (document.body.inert || document.hidden) return;
    const target = (useRaw ? original : formatted)[next];
    if (!target) return;
    if (useRaw === raw) anchor.current = target.start;
    navigated.current = true;
    setPage(next);
    setRaw(useRaw);
    props.onPageChange?.(next, anchor.current, useRaw);
  }
  return (
    <div
      className={styles["long-message"]}
      ref={root}
      data-reader-page={current}
      data-reader-offset={part.start}
      data-reader-raw={raw ? "1" : "0"}
    >
      <nav aria-label="长消息翻页">
        <span aria-live="polite">
          {raw ? "原文" : "排版"} {current + 1} / {pages.length}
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
        <button
          type="button"
          onClick={() =>
            move(locate(raw ? formatted : original, anchor.current), !raw)
          }
        >
          {raw ? "排版" : "原文"}
        </button>
      </nav>
      <div
        dir="auto"
        className={raw ? styles["reader-text"] : "markdown-body"}
        data-block-offset={raw ? part.start : undefined}
        onDoubleClickCapture={(event) => {
          if (
            document.body.inert ||
            document.hidden ||
            (event.target as HTMLElement).closest("a, button")
          )
            return;
          props.onDoubleClickCapture?.(event);
        }}
        style={{ fontSize: props.fontSize, fontFamily: props.fontFamily }}
      >
        {raw ? (
          content.slice(part.start, part.end)
        ) : (
          <FormattedPage
            key={part.start}
            text={content}
            page={part}
            definitions={definitions}
          />
        )}
      </div>
    </div>
  );
}
