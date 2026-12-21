import { TemporaryFailure, retryAfter } from "./resume";
import { CHANGE_KEY } from "./vault";
import { traceUI } from "./ui-trace";

export const epoch = () => localStorage.getItem(CHANGE_KEY);
export function publish(kind: "active" | "locked", pendingLogout?: string) {
  const stamp =
    kind +
    ":" +
    crypto.getRandomValues(new Uint32Array(4)).join("-") +
    (pendingLogout ? ":" + pendingLogout : "");
  try {
    localStorage.setItem(CHANGE_KEY, stamp);
    return stamp;
  } catch (error) {
    // A pending logout marker is longer than an ordinary active epoch.
    // Prefer a compact durable lock over a queued retry when storage fills.
    if (
      kind !== "locked" ||
      !(error instanceof DOMException) ||
      error.name !== "QuotaExceededError"
    )
      throw error;
    localStorage.setItem(CHANGE_KEY, "locked:");
    return "locked:";
  }
}
export function validTag(tag: unknown): tag is string {
  return typeof tag === "string" && /^[0-9a-f]{64}$/.test(tag);
}
export class AccessPage extends Error {
  constructor(
    readonly kind: "denied" | "redirect" | "html",
    readonly cooldown = 0,
  ) {
    super("Site access not verified");
  }
}

// A private-host challenge can arrive in place of an account or sync
// response. Never follow a redirect with a POST, read a challenge page as
// JSON, or infer credential expiry from an untyped 401.
export function siteResponse(res: Response): AccessPage | undefined {
  const retry = res.headers?.get("retry-after");
  const cooldown = retry ? retryAfter(retry) : 0;
  const mime = res.headers
    ?.get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (
    res.type === "opaqueredirect" ||
    (res.status >= 300 && res.status < 400)
  ) {
    traceUI("site-redirect");
    return new AccessPage("redirect", cooldown);
  }
  if (
    (res.status === 401 || res.status === 403) &&
    mime !== "application/json"
  ) {
    traceUI("site-denied");
    return new AccessPage("denied", cooldown);
  }
  if (res.ok && (mime === "text/html" || mime === "application/xhtml+xml")) {
    traceUI("site-html");
    return new AccessPage("html", cooldown);
  }
}

export class InterruptedCheck extends TemporaryFailure {}
function connectionFailure(error: unknown): never {
  if (
    error instanceof TypeError ||
    ((error instanceof Error || error instanceof DOMException) &&
      (error.name === "TimeoutError" || error.name === "AbortError"))
  ) {
    traceUI(
      error instanceof TypeError
        ? "transport"
        : error.name === "AbortError"
        ? "abort"
        : "timeout",
    );
    throw new InterruptedCheck();
  }
  throw error;
}

export async function request(
  action: string,
  fields: Record<string, string> = {},
) {
  const validation = action === "session" || action === "check";
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("Timed out", "TimeoutError")),
    25000,
  );
  try {
    const res = await fetch("/api/account", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "X-NextChat-Account": "1",
      },
      body: JSON.stringify({ action, ...fields }),
      signal: controller.signal,
    }).catch(validation ? connectionFailure : undefined);
    const challenge = siteResponse(res);
    if (challenge) throw challenge;
    if (res.status === 429) {
      traceUI("throttled");
      if (validation)
        throw new TemporaryFailure(retryAfter(res.headers?.get("retry-after")));
      return { res, data: {} };
    }
    if (validation && [408, 499, 500, 502, 503, 504].includes(res.status)) {
      // Never continue an unlocked session if the site explicitly disabled
      // authentication. Network errors and temporary gateway failures differ.
      if (
        res.status === 503 &&
        res.headers
          ?.get("content-type")
          ?.toLowerCase()
          .startsWith("application/json")
      ) {
        const data = await res.json().catch(() => null);
        if (data?.unconfigured) return { res, data };
      }
      // A client cancellation is normally visible only to the gateway.
      // If relayed as HTTP, its (often empty) body is not an auth verdict.
      const retry = res.headers?.get("retry-after");
      const cooldown = retry ? retryAfter(retry) : 0;
      if (res.status === 408 || res.status === 499) {
        traceUI(res.status === 499 ? "abort" : "timeout");
        throw new InterruptedCheck(cooldown);
      }
      traceUI("gateway");
      throw new TemporaryFailure(cooldown);
    }
    // Never retry submitted credentials or interpret a malformed body as
    // a grant. A connection drop during a successful body read is transient.
    const data = await res
      .json()
      .catch(validation && res.ok ? connectionFailure : undefined);
    return { res, data };
  } finally {
    clearTimeout(timer);
  }
}

// Serialize cookie mutations across tabs. A frozen tab must not leave other
// documents waiting indefinitely; a timed-out queued callback never runs fn.
export async function serial<T>(fn: () => Promise<T>): Promise<T> {
  if (!navigator.locks || !window.isSecureContext)
    throw Error("Secure context required");
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      traceUI("account-busy");
      reject(new TemporaryFailure());
    }, 15000);
    void navigator.locks
      .request("nc-account", async () => {
        clearTimeout(timer);
        if (expired) return;
        resolve(await fn());
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

export function reload() {
  // A fresh account starts at its own encrypted selection without an old hash.
  window.history.replaceState(null, "", "/");
  window.location.reload();
}
