// An allow-list, not a generic logger. No user-supplied strings, wall clock,
// values, IDs, exception messages, URLs or stacks are accepted or persisted.
const codes = [
  "boot",
  "discarded",
  "freeze",
  "resume",
  "guard",
  "site-redirect",
  "site-denied",
  "site-html",
  "site-retry",
  "site-ok",
  "sync-wake",
  "sync-ok",
  "sync-delay",
  "abort",
  "timeout",
  "transport",
  "throttled",
  "gateway",
  "hide",
  "visible",
  "cached",
  "restored",
  "paused",
  "authorized",
  "gated",
  "online",
  "offline",
  "touch",
  "release",
  "cancel",
  "drag",
  "click",
  "select",
  "navigated",
  "chat",
  "list",
  "other",
  "reader",
  "missing",
  "slow",
  "blocked",
  "asset",
  "runtime",
  "promise",
  "render",
  "fallback",
] as const;
type Code = (typeof codes)[number];
type Row = [Code, number, number];
const key = "nc:ui-trace:v1";
const max = 60;
let recent: Row[] | undefined;
let last = 0;
function validCode(v: unknown): v is Code {
  return typeof v === "string" && codes.some((c) => v === c);
}
function historyRows() {
  if (recent) return recent;
  let rows: Row[] = [];
  try {
    const raw = sessionStorage.getItem(key);
    if (raw && raw.length < 5000) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed))
        rows = parsed
          .slice(-max)
          .filter(
            (r): r is Row =>
              Array.isArray(r) &&
              r.length === 3 &&
              validCode(r[0]) &&
              Number.isInteger(r[1]) &&
              r[1] >= 0 &&
              r[1] <= 999 &&
              Number.isInteger(r[2]) &&
              r[2] >= 0 &&
              r[2] <= 31,
          );
    }
  } catch {
    /* Diagnostics are optional on private browsers. */
  }
  return (recent = rows);
}
export function traceUI(event: Code) {
  if (typeof document === "undefined" || !validCode(event)) return;
  try {
    const now = performance.now();
    const flags =
      Number(document.hidden) +
      2 * Number(!!document.body?.inert) +
      4 * Number(!!document.documentElement.dataset.ncStatus) +
      8 * Number(!!document.querySelector(".modal-mask,dialog[open]")) +
      16 * Number(navigator.onLine === false);
    const rows = historyRows();
    rows.push([
      event,
      last ? Math.max(0, Math.min(999, Math.round((now - last) / 10))) : 0,
      flags,
    ]);
    last = now;
    if (rows.length > max) rows.shift();
    sessionStorage.setItem(key, JSON.stringify(rows));
  } catch {
    /* No storage failure can block a chat. */
  }
}
export function readTrace() {
  return historyRows()
    .map(
      ([event, t, flags]) =>
        event + " +" + t * 10 + (t === 999 ? "+" : "") + "ms [" + flags + "]",
    )
    .join("\n");
}
export function clearTrace() {
  recent = [];
  last = 0;
  try {
    sessionStorage.removeItem(key);
  } catch {}
}
export function observeUI() {
  const remove: Array<() => void> = [];
  const listen = (
    target: EventTarget,
    name: string,
    fn: (e: Event) => void,
  ) => {
    target.addEventListener(name, fn, { capture: true, passive: true });
    remove.push(() => target.removeEventListener(name, fn, true));
  };
  traceUI(
    (document as Document & { wasDiscarded?: boolean }).wasDiscarded
      ? "discarded"
      : "boot",
  );
  for (const [name, code] of Object.entries({
    pagehide: "hide",
    online: "online",
    offline: "offline",
    error: "runtime",
    unhandledrejection: "promise",
    "nc-view-restored": "restored",
    "nc-account-ready": "authorized",
    "nc-account-paused": "paused",
    "nc-save-draft": "gated",
  } as const))
    listen(window, name, (event) => {
      if (name === "error" && event.target !== window) {
        if (
          event.target instanceof HTMLScriptElement ||
          event.target instanceof HTMLLinkElement
        )
          traceUI("asset");
        return;
      }
      traceUI(code);
    });
  listen(window, "pageshow", (e) =>
    traceUI((e as PageTransitionEvent).persisted ? "cached" : "visible"),
  );
  listen(document, "visibilitychange", () =>
    traceUI(document.hidden ? "hide" : "visible"),
  );
  listen(document, "freeze", () => traceUI("freeze"));
  listen(document, "resume", () => traceUI("resume"));
  for (const [name, code] of Object.entries({
    touchstart: "touch",
    touchend: "release",
    touchcancel: "cancel",
    click: "click",
  } as const)) {
    listen(document, name, (e) => {
      if (
        !(e.target instanceof Element) ||
        !e.target.closest("[data-rfd-draggable-id]")
      )
        return;
      traceUI(code);
      if (name === "touchend")
        queueMicrotask(() => {
          if (e.defaultPrevented) traceUI("drag");
        });
    });
  }
  let obs: PerformanceObserver | undefined;
  try {
    if (
      typeof PerformanceObserver !== "undefined" &&
      PerformanceObserver.supportedEntryTypes?.includes("longtask")
    ) {
      obs = new PerformanceObserver((list) => {
        if (list.getEntries().some((e) => e.duration >= 200)) traceUI("slow");
      });
      obs.observe({ entryTypes: ["longtask"] });
    }
  } catch {
    /* Optional on mobile. */
  }
  return () => {
    remove.forEach((fn) => fn());
    obs?.disconnect();
  };
}
