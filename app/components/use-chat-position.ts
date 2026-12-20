import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { viewStorage } from "../account/vault";
import { validId } from "../account/protocol";

type Position = {
  top: number;
  bottom: boolean;
  start: number;
  id?: string;
  revision?: string;
  block?: number;
  delta?: number;
  // Only set for an in-memory rotation. Saved bookmarks keep pixel deltas.
  reflowFraction?: number;
};

function read<T>(key: string): T | undefined {
  try {
    return JSON.parse(viewStorage()?.read(key) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

// Only a layout hint, not an integrity check. The vault authenticates the
// whole bookmark, including its account, local session and message ID.
export function textRevision(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; ++i)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return `${text.length}-${hash >>> 0}`;
}

type Page = { revision: string; page: number; offset: number; raw: boolean };

// Mounted with a key that changes on edits. Keep a page per long message so
// sliding a message out of the render window does not reset its mode or page.
export function useReadingPage(session: string, id: string, revision: string) {
  const key =
    validId(session) && validId(id) && revision ? `page:${session}:${id}` : "";
  const [initial] = useState(() => {
    const saved = key ? read<Page>(key) : undefined;
    if (
      saved?.revision === revision &&
      Number.isSafeInteger(saved.offset) &&
      saved.offset >= 0 &&
      Number.isSafeInteger(saved.page) &&
      saved.page >= 0 &&
      typeof saved.raw === "boolean"
    )
      return saved;
  });
  return {
    initialOffset: initial?.offset,
    initialPage: initial?.page,
    initialRaw: initial?.raw,
    onPageChange(page: number, offset: number, raw: boolean) {
      if (key)
        viewStorage()?.write(
          key,
          JSON.stringify({ revision, page, offset, raw }),
        );
    },
  };
}

// Window indices include the mask/greeting. Prefer the anchor ID over a stale
// index when a cloud merge inserted or removed earlier messages.
export function readingWindow(
  position: Position | undefined,
  messages: { id: string }[],
  contextLength: number,
  total: number,
  size: number,
) {
  const last = Math.max(0, total - size);
  if (!position?.id || position.bottom) return last;
  const index = messages.findIndex((item) => item.id === position.id);
  if (index === -1) return last;
  const target = contextLength + index;
  const start = position.start;
  return target >= start && target < start + size * 3
    ? Math.min(last, start)
    : Math.max(0, target - size);
}

const rows = (node: HTMLElement) =>
  Array.from(node.querySelectorAll<HTMLElement>("[data-reading-id]"));
const blocks = (row: HTMLElement) =>
  Array.from(row.querySelectorAll<HTMLElement>("[data-block-offset]"));

function capture(node: HTMLElement, reflow = false): Position {
  const top = Math.max(0, node.scrollTop);
  const bottom =
    node.dataset.atEnd !== "0" &&
    node.scrollHeight - node.clientHeight - top <= 4;
  const start = Number(node.dataset.windowStart ?? 0);
  const bounds = node.getBoundingClientRect();
  const visible = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom;
  };
  const row = rows(node).find(visible);
  if (!row) return { top, bottom, start };
  const block = blocks(row).find(visible);
  const anchor = (block ?? row).getBoundingClientRect();
  const delta = anchor.top - bounds.top;
  return {
    top,
    bottom,
    start,
    id: row.dataset.readingId,
    revision: row.dataset.readingRev,
    block: block ? Number(block.dataset.blockOffset) : undefined,
    delta,
    reflowFraction:
      reflow && delta < 0 && anchor.height > 0
        ? delta / anchor.height
        : undefined,
  };
}

function restore(node: HTMLElement, mark: Position) {
  if (mark.bottom) {
    node.scrollTop = node.scrollHeight;
    return;
  }
  const row =
    mark.id && rows(node).find((r) => r.dataset.readingId === mark.id);
  if (!row) {
    node.scrollTop = mark.id ? node.scrollHeight : mark.top;
    return;
  }
  const same = row.dataset.readingRev === mark.revision;
  const block =
    same && mark.block !== undefined
      ? blocks(row).find((b) => Number(b.dataset.blockOffset) === mark.block)
      : undefined;
  const anchor = (block ?? row).getBoundingClientRect();
  const delta =
    mark.reflowFraction === undefined
      ? mark.delta ?? 0
      : anchor.height * mark.reflowFraction;
  const offset = same && (mark.block === undefined || block) ? delta : 0;
  node.scrollTop += anchor.top - node.getBoundingClientRect().top - offset;
}

// ChatView is keyed by local session ID. No chat-store updates, transcript
// copies or cloud work on scroll. Flush synchronously before unmount or pause.
export function useChatPosition(
  ref: RefObject<HTMLDivElement | null>,
  session?: string,
) {
  const key = validId(session) ? "position:" + session : "";
  const [initial] = useState(() => {
    const saved = key ? read<Position>(key) : undefined;
    if (
      saved &&
      Number.isFinite(saved.top) &&
      typeof saved.bottom === "boolean" &&
      Number.isSafeInteger(saved.start) &&
      saved.start >= 0
    )
      return saved;
  });
  const [revisions] = useState(
    () => new WeakMap<object, { text: string; rev: string }>(),
  );
  function revision(message: object, text: string) {
    const cached = revisions.get(message);
    if (cached?.text === text) return cached.rev;
    const rev = textRevision(text);
    revisions.set(message, { text, rev });
    return rev;
  }

  const restoring = useRef(false);
  const pending = useRef<Position | undefined>(undefined);
  const apply = useRef<(mark?: Position) => void>(() => {});
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    let suspended: Position | undefined;
    let active: Position | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let observer: ResizeObserver | undefined;
    let frame = 0;
    let last = JSON.stringify(initial);

    function save() {
      if (!key || !node || !node.clientHeight || suspended) return;
      const text = JSON.stringify(capture(node));
      if (last !== text && viewStorage()?.write(key, text)) last = text;
    }
    function schedule() {
      if (!key || suspended || document.body.inert || restoring.current) return;
      if (active) stop();
      clearTimeout(timer);
      timer = setTimeout(save, 180);
    }
    function stop() {
      active = undefined;
      observer?.disconnect();
      clearTimeout(settle);
      if (frame) cancelAnimationFrame(frame);
      restoring.current = false;
    }
    function align() {
      if (!node || !active) return;
      restoring.current = true;
      restore(node, active);
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        restoring.current = false;
      });
    }
    apply.current = (mark) => {
      stop();
      if (!mark) return;
      active = mark;
      align();
      // Markdown, images and fonts may change heights after first paint.
      // Stop adjusting immediately when the user starts to read/scroll.
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(align);
        for (const child of node.children) observer.observe(child);
      }
      settle = setTimeout(stop, 2500);
    };
    function pause() {
      if (suspended || !node?.clientHeight) return;
      stop();
      save();
      suspended = capture(node);
    }
    function resume() {
      if (!suspended) return;
      apply.current(suspended);
      suspended = undefined;
    }
    function reflow() {
      if (
        !node?.clientHeight ||
        suspended ||
        document.body.inert ||
        document.hidden
      )
        return;
      apply.current(capture(node, true));
    }
    apply.current(initial);
    const intent = ["pointerdown", "touchstart", "wheel", "keydown"];
    for (const name of intent)
      node.addEventListener(name, stop, { passive: true });
    node.addEventListener("scroll", schedule, { passive: true });
    node.addEventListener("animationend", align);
    node.addEventListener("nc-reader-reflow", reflow);
    window.addEventListener("pagehide", pause);
    window.addEventListener("nc-save-draft", pause);
    window.addEventListener("nc-view-restored", resume);
    return () => {
      clearTimeout(timer);
      stop();
      save();
      for (const name of intent) node.removeEventListener(name, stop);
      node.removeEventListener("scroll", schedule);
      node.removeEventListener("animationend", align);
      node.removeEventListener("nc-reader-reflow", reflow);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("nc-save-draft", pause);
      window.removeEventListener("nc-view-restored", resume);
    };
  }, [ref, key, initial]);

  useLayoutEffect(() => {
    if (!pending.current) return;
    apply.current(pending.current);
    pending.current = undefined;
  });

  return {
    initial,
    revision,
    restoring,
    preserveWindow(node: HTMLElement) {
      pending.current = capture(node);
    },
    cancel() {
      pending.current = undefined;
      apply.current();
    },
  };
}
