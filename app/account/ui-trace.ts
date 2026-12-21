// An allow-list, not a generic logger. No user-supplied strings, wall clock,
// values, IDs, exception messages, URLs or stacks are accepted or persisted.
const codes = [
  "boot",
  "discarded",
  "nav-new",
  "nav-reload",
  "nav-history",
  "paint",
  "late-paint",
  "freeze",
  "resume",
  "guard",
  "prompt",
  "site-redirect",
  "site-denied",
  "site-html",
  "site-retry",
  "site-ok",
  "site-stop",
  "account-start",
  "account-check",
  "account-ok",
  "account-denied",
  "account-invalid",
  "account-busy",
  "sync-wake",
  "sync-check",
  "sync-failed",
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
  "back-touch",
  "back-release",
  "back-cancel",
  "back-click",
  "reader-touch",
  "reader-scroll",
  "select",
  "navigated",
  "chat",
  "list",
  "other",
  "reader",
  "missing",
  "slow",
  "stall",
  "input-lag",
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
  try {
    // Inspect only the enum. A navigation entry also contains a private URL.
    const [nav] = performance.getEntriesByType(
      "navigation",
    ) as PerformanceNavigationTiming[];
    if (nav?.type === "reload") traceUI("nav-reload");
    if (nav?.type === "back_forward") traceUI("nav-history");
    if (nav?.type === "navigate") traceUI("nav-new");
  } catch {
    /* Older engines may not implement navigation timing. */
  }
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
  // Collapse bursts. Don't write to storage on every scrolling frame, and
  // don't let a single slow interaction evict the preceding wake evidence.
  const lastSample = new Map<Code, number>();
  const sample = (code: Code) => {
    const now = performance.now();
    if (now - (lastSample.get(code) ?? -Infinity) < 2000) return;
    lastSample.set(code, now);
    traceUI(code);
  };
  listen(document, "scroll", (event) => {
    if (
      event.target instanceof Element &&
      event.target.hasAttribute("data-nc-reader")
    )
      sample("reader-scroll");
  });
  for (const [name, [code, back]] of Object.entries({
    touchstart: ["touch", "back-touch"],
    touchend: ["release", "back-release"],
    touchcancel: ["cancel", "back-cancel"],
    click: ["click", "back-click"],
  } as const)) {
    listen(document, name, (e) => {
      if (!(e.target instanceof Element)) return;
      if (e.target.closest("[data-nc-back]")) return traceUI(back);
      if (!e.target.closest("[data-rfd-draggable-id]")) {
        if (name === "touchstart" && e.target.closest("[data-nc-reader]"))
          sample("reader-touch");
        return;
      }
      traceUI(code);
      if (name === "touchend")
        queueMicrotask(() => {
          if (e.defaultPrevented) traceUI("drag");
        });
    });
  }
  // Only paint can be buffered. Never carry prior interaction samples into
  // a new observer, or persist event names, targets, attribution or timings.
  for (const type of ["paint", "longtask", "event"]) {
    try {
      if (!PerformanceObserver.supportedEntryTypes?.includes(type)) continue;
      const obs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        if (type === "paint") {
          const paint = entries.find(
            (e) => e.name === "first-contentful-paint",
          );
          if (paint) traceUI(paint.startTime >= 3500 ? "late-paint" : "paint");
        } else if (type === "longtask") {
          if (entries.some((e) => e.duration >= 1000)) sample("stall");
          else if (entries.some((e) => e.duration >= 200)) sample("slow");
        } else if (
          entries.some(
            (e) =>
              e.duration >= 200 &&
              [
                "pointerdown",
                "pointerup",
                "click",
                "touchstart",
                "touchend",
              ].includes(e.name),
          )
        )
          sample("input-lag");
      });
      obs.observe({ type, buffered: type === "paint" });
      remove.push(() => obs.disconnect());
    } catch {
      /* Optional, and support differs by entry type on mobile. */
    }
  }
  return () => {
    remove.forEach((fn) => fn());
  };
}
