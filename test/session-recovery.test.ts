import { jest } from "@jest/globals";
import { localLifetime, nextCheck, retryAfter } from "../app/account/resume";

const lock = jest.fn(),
  unlock = jest.fn();
jest.unstable_mockModule("@/app/account/vault", () => ({
  CHANGE_KEY: "test:recovery",
  LOCK_EVENT: "test:vault-fault",
  lock,
  unlock,
}));
jest.unstable_mockModule("@/app/components/home", () => ({ Home: () => null }));
const { liveSession, reveal } = await import("../app/account/live-session");
const originalFetch = global.fetch;
const remote = jest.fn<typeof fetch>();
const ui = {
  open: jest.fn(),
  lock: jest.fn(),
  waiting: jest.fn(),
  privacy: jest.fn(),
};
const grant = {
  id: "fixture",
  sessionTag: "c".repeat(64),
  keyTag: "d".repeat(64),
};
function response(status = 200, data: unknown = grant) {
  return {
    status,
    ok: status === 200,
    json: async () => data,
    headers: new Headers({
      "Content-Type": "application/json",
      ...(status === 429 && { "Retry-After": "90" }),
    }),
  } as Response;
}
let hidden = false,
  online = true,
  session: ReturnType<typeof liveSession>;
const start = () => {
  session = liveSession(ui);
};
const visibility = (state: boolean) => {
  hidden = state;
  document.dispatchEvent(new Event("visibilitychange"));
};
const connect = () => {
  online = true;
  window.dispatchEvent(new Event("online"));
};
const tick = (ms = 1) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  localStorage.clear();
  hidden = false;
  online = true;
  jest.useFakeTimers();
  jest.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  jest.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (_: string, fn: () => Promise<void>) => fn(),
    },
  });
  global.fetch = remote.mockReset().mockResolvedValue(response());
});
afterEach(() => {
  session?.retire();
  reveal();
  global.fetch = originalFetch;
  Reflect.deleteProperty(window, "isSecureContext");
  Reflect.deleteProperty(navigator, "locks");
  delete document.documentElement.dataset.ncPaused;
  localStorage.clear();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});
test("cold start waits when hidden or offline, merges duplicate online events", async () => {
  hidden = true;
  online = false;
  start();
  await tick(5000);
  visibility(false);
  await tick(5000);
  expect(remote).not.toHaveBeenCalled();
  expect(ui.open).not.toHaveBeenCalled();
  connect();
  connect();
  await tick();
  connect();
  await tick(5000);
  expect(remote).toHaveBeenCalledTimes(1);
  expect(ui.open).toHaveBeenCalledTimes(1);
  expect(unlock).toHaveBeenCalledTimes(1);
});
test("outages back off, without assigning a key to a cold workspace", async () => {
  remote
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(response(502));
  start();
  await tick(3999);
  expect(ui.open).not.toHaveBeenCalled();
  expect(unlock).not.toHaveBeenCalled();
  expect(remote).toHaveBeenCalledTimes(2);
  await tick();
  expect(ui.open).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(3);
});
test.each([
  "denied",
  "malformed",
  "disabled",
  "outage",
  "changed",
  "cancelled",
  "during",
  "invalidTag",
])("cold start fails closed for %s", async (cause) => {
  if (cause === "denied") remote.mockResolvedValue(response(403));
  if (cause === "malformed") remote.mockResolvedValue(response(200, null));
  if (cause === "disabled")
    remote.mockResolvedValue(response(503, { unconfigured: true }));
  if (cause === "outage") remote.mockRejectedValue(new TypeError());
  if (cause === "invalidTag")
    remote.mockResolvedValue(
      response(200, { ...grant, sessionTag: "untrusted" }),
    );
  if (cause === "changed")
    localStorage.setItem("test:recovery", "locked:fixture");
  if (cause === "during" || cause === "cancelled") {
    remote.mockImplementationOnce(async () => {
      await Promise.resolve();
      if (cause === "during")
        localStorage.setItem("test:recovery", "active:other");
      else session.retire();
      return response();
    });
  }
  start();
  await tick(120000);
  expect(ui.open).not.toHaveBeenCalled();
  expect(unlock).not.toHaveBeenCalled();
  if (cause === "outage") {
    expect(remote.mock.calls.length).toBeGreaterThan(2);
    expect(remote.mock.calls.length).toBeLessThan(10);
    session.retire();
  } else expect(remote).toHaveBeenCalledTimes(cause === "changed" ? 0 : 1);
  expect(jest.getTimerCount()).toBe(0);
});
test("a previous foreground success cannot open the private tree", async () => {
  let resolve!: (value: Response) => void;
  remote
    .mockImplementationOnce(async () => {
      visibility(true);
      visibility(false);
      return response();
    })
    .mockImplementationOnce(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
  start();
  await tick();
  expect(ui.open).not.toHaveBeenCalled();
  expect(remote).toHaveBeenCalledTimes(2);
  resolve(response());
  await tick();
  expect(ui.open).toHaveBeenCalledTimes(1);
});
test("long offline interval expires exactly at 24h, sync stays paused", async () => {
  start();
  await tick();
  online = false;
  window.dispatchEvent(new Event("offline"));
  await tick(localLifetime - 2);
  expect(document.documentElement.dataset.ncPaused).toBe("1");
  expect(lock).not.toHaveBeenCalled();
  expect(ui.open).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(lock).toHaveBeenCalledTimes(1);
  expect(ui.lock).toHaveBeenCalledTimes(1);
  connect();
  await tick(5000);
  expect(remote).toHaveBeenCalledTimes(1);
});
test("high traffic honours retry-after despite foreground, sync and online notifications", async () => {
  remote.mockResolvedValueOnce(response(429));
  start();
  await tick(35000);
  visibility(true);
  visibility(false);
  connect();
  window.dispatchEvent(new Event("nc-check-account"));
  await tick(54999);
  expect(remote).toHaveBeenCalledTimes(1);
  await tick();
  expect(remote).toHaveBeenCalledTimes(2);
  expect(ui.open).toHaveBeenCalledTimes(1);
});
test("account lock queue timeout cancels a previous callback", async () => {
  let release!: () => void;
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (_: string, fn: () => Promise<void>) => {
        await new Promise<void>((r) => {
          release = r;
        });
        await fn();
      },
    },
  });
  start();
  await tick(15000);
  release();
  await tick();
  expect(remote).not.toHaveBeenCalled();
  expect(ui.open).not.toHaveBeenCalled();
});
test("timer hints allow proactive refresh but cannot spin or extend heartbeat", () => {
  expect(nextCheck(Date.now() + 70000)).toBe(40000);
  expect(nextCheck(Date.now() - 10000)).toBe(5000);
  expect(nextCheck(Date.now() + 900000)).toBe(120000);
  expect(retryAfter("bad data")).toBe(60000);
  const date = new Date(Date.now() + 180000);
  expect(retryAfter(date.toUTCString())).toBeGreaterThan(178000);
});

const resumed = () => {
  expect(document.body.inert).toBe(false);
  expect(document.body.style.opacity).toBe("");
  expect(document.documentElement.style.visibility).toBe("");
  expect(document.documentElement.dataset.ncStatus).toBeUndefined();
  expect(document.documentElement.dataset.ncPaused).toBeUndefined();
};
const protectedView = () => {
  expect(document.body.inert).toBe(true);
  expect(document.body.style.opacity).toBe("0");
  expect(document.documentElement.style.visibility).toBe("hidden");
  expect(document.documentElement.dataset.ncPaused).toBe("1");
};
const dispatch = (name: string) => window.dispatchEvent(new Event(name));
const challenge = { status: 401, ok: false } as Response;

test.each(["frame", "timer", "early", "freeze", "cold"])(
  "recovers without a foreground event via %s",
  async (scenario) => {
    hidden = scenario === "cold";
    start();
    await tick();
    if (!hidden) {
      if (scenario === "freeze") {
        hidden = true;
        document.dispatchEvent(new Event("freeze"));
      } else visibility(true);
      protectedView();
    }
    if (scenario === "timer") await tick(50);
    if (scenario === "early") {
      await tick(120_000);
      document.dispatchEvent(new Event("resume"));
      dispatch("focus");
      protectedView();
    }
    hidden = false;
    await tick(scenario === "timer" ? 750 : 30);
    resumed();
    expect(remote).toHaveBeenCalledTimes(scenario === "early" ? 2 : 1);
    expect(ui.open).toHaveBeenCalledTimes(1);
    expect(unlock).toHaveBeenCalledTimes(1);
  },
);
test("returning without visibility or online events still checks once", async () => {
  start();
  await tick();
  visibility(true);
  online = false;
  dispatch("offline");
  hidden = false;
  await tick(2000);
  expect(document.body.inert).toBe(false);
  expect(document.documentElement.dataset.ncPaused).toBe("1");
  expect(remote).toHaveBeenCalledTimes(1);
  online = true;
  await tick(1000);
  resumed();
  expect(remote).toHaveBeenCalledTimes(2);
  expect(unlock).toHaveBeenCalledTimes(1);
});
test("a covered click can restore but cannot reach a private action", async () => {
  start();
  await tick();
  visibility(true);
  hidden = false;
  const action = jest.fn();
  const target = document.createElement("button");
  target.addEventListener("click", action);
  document.body.append(target);
  try {
    target.click();
    resumed();
    expect(action).not.toHaveBeenCalled();
    target.click();
    expect(action).toHaveBeenCalledTimes(1);
  } finally {
    target.remove();
  }
});

test.each(["cold", "check", "sync"])(
  "site challenge needs a fresh matching server response before revealing %s",
  async (mode) => {
    if (mode === "cold") remote.mockResolvedValueOnce(challenge);
    start();
    await tick();
    if (mode === "check") {
      remote.mockResolvedValueOnce(challenge);
      dispatch("nc-check-account");
      await tick();
    }
    if (mode === "sync") dispatch("nc-site-access-blocked");
    if (mode === "cold") expect(unlock).not.toHaveBeenCalled();
    else protectedView();
    for (let n = 0; n < 3; ++n) {
      dispatch("focus");
      dispatch("online");
      dispatch("nc-retry-account");
      dispatch("nc-site-access-blocked");
      visibility(false);
    }
    await tick(990);
    if (mode !== "cold") protectedView();
    expect(remote).toHaveBeenCalledTimes(mode === "check" ? 2 : 1);
    await tick(20);
    resumed();
    expect(remote).toHaveBeenCalledTimes(mode === "check" ? 3 : 2);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(ui.open).toHaveBeenCalledTimes(1);
    expect(lock).not.toHaveBeenCalled();
  },
);

test.each([
  "denied",
  "network",
  "switch",
  "key",
  "session",
  "revoke",
  "epoch",
  "fault",
])("a site challenge cannot resume on %s", async (cause) => {
  start();
  await tick();
  let finish!: (res: Response) => void;
  remote.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  dispatch("nc-site-access-blocked");
  await tick(1000);
  protectedView();
  if (cause === "epoch") localStorage.setItem("test:recovery", "locked:other");
  if (cause === "fault") dispatch("test:vault-fault");
  const next = { ...grant };
  if (cause === "switch") next.id = "other";
  if (cause === "key") next.keyTag = "1".repeat(64);
  if (cause === "session") next.sessionTag = "1".repeat(64);
  finish(
    cause === "denied"
      ? challenge
      : response(
          cause === "network" ? 503 : cause === "revoke" ? 403 : 200,
          next,
        ),
  );
  await tick();
  visibility(false);
  connect();
  dispatch("nc-retry-account");
  await tick(60000);
  expect(remote).toHaveBeenCalledTimes(2);
  expect(ui.lock).toHaveBeenCalledTimes(1);
  expect(lock).toHaveBeenCalledTimes(1);
  expect(unlock).toHaveBeenCalledTimes(1);
  protectedView();
});
test("a site challenge invalidates a preexisting check and ignores stale success", async () => {
  start();
  await tick();
  let finish!: (res: Response) => void;
  const pending = () =>
    new Promise<Response>((resolve) => {
      finish = resolve;
    });
  remote.mockImplementationOnce(pending).mockImplementationOnce(pending);
  dispatch("nc-check-account");
  await tick();
  dispatch("nc-site-access-blocked");
  finish(response());
  await tick(1001);
  protectedView();
  visibility(true);
  finish(response());
  await tick();
  protectedView();
  expect(remote).toHaveBeenCalledTimes(3);
  visibility(false);
  protectedView();
  await tick();
  resumed();
  expect(remote).toHaveBeenCalledTimes(4);
  expect(ui.open).toHaveBeenCalledTimes(1);
});

test("weak network retries coalesce wake storms without blocking manual retries", async () => {
  start();
  await tick();
  remote
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(response(429));
  dispatch("nc-check-account");
  await tick();
  for (let n = 0; n < 4; ++n) {
    visibility(true);
    visibility(false);
    connect();
    await tick(100);
  }
  expect(remote).toHaveBeenCalledTimes(2);
  dispatch("nc-retry-account");
  await tick();
  expect(remote).toHaveBeenCalledTimes(3);
  dispatch("nc-retry-account");
  visibility(true);
  visibility(false);
  connect();
  await tick(89_990);
  expect(remote).toHaveBeenCalledTimes(3);
  expect(document.documentElement.dataset.ncPaused).toBe("1");
  await tick(20);
  expect(remote).toHaveBeenCalledTimes(4);
  resumed();
});

test.each([408, 499])(
  "an interrupted identity response (%i) keeps only an existing lease, then rechecks",
  async (status) => {
    const interrupted = {
      status,
      ok: false,
      json: async () => {
        throw new SyntaxError("empty");
      },
    } as unknown as Response;
    remote.mockResolvedValueOnce(interrupted);
    start();
    await tick(999);
    expect(ui.lock).not.toHaveBeenCalled();
    expect(unlock).not.toHaveBeenCalled();
    expect(document.documentElement.dataset.ncPaused).toBe("1");
    await tick(1);
    resumed();
    remote.mockResolvedValueOnce(interrupted);
    dispatch("nc-check-account");
    await tick(999);
    expect(ui.lock).not.toHaveBeenCalled();
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(document.body.inert).toBe(false);
    expect(document.documentElement.dataset.ncPaused).toBe("1");
    await tick(1);
    resumed();
    expect(remote).toHaveBeenCalledTimes(4);
    expect(unlock).toHaveBeenCalledTimes(1);
  },
);

test.each(["matching", "denied", "interrupted", "key", "epoch"])(
  "a lost connection during site verification permits only one replacement (%s)",
  async (result) => {
    start();
    await tick();
    const disconnect = async () => {
      online = false;
      dispatch("offline");
      throw new DOMException("interrupted", "AbortError");
    };
    remote.mockImplementationOnce(disconnect);
    dispatch("nc-site-access-blocked");
    await tick(2000);
    protectedView();
    expect(lock).not.toHaveBeenCalled();
    expect(remote).toHaveBeenCalledTimes(2);
    if (result === "epoch")
      localStorage.setItem("test:recovery", "active:different");
    if (result === "denied") remote.mockResolvedValueOnce(challenge);
    if (result === "interrupted") remote.mockImplementationOnce(disconnect);
    if (result === "key")
      remote.mockResolvedValueOnce(
        response(200, { ...grant, keyTag: "1".repeat(64) }),
      );
    connect();
    connect();
    await tick(2000);
    if (result === "matching") {
      resumed();
      expect(lock).not.toHaveBeenCalled();
    } else {
      expect(lock).toHaveBeenCalledTimes(1);
      protectedView();
    }
    if (result !== "matching") connect();
    await tick(60000);
    expect(remote).toHaveBeenCalledTimes(result === "epoch" ? 2 : 3);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(ui.open).toHaveBeenCalledTimes(1);
  },
);

test.each([401, 503, 499])(
  "identity status %i honours a server wait across wake signals",
  async (status) => {
    const unavailable = response(status);
    unavailable.headers.set("Retry-After", "93");
    if (status === 401) unavailable.headers.delete("Content-Type");
    remote.mockResolvedValueOnce(unavailable);
    start();
    await tick(3000);
    visibility(true);
    visibility(false);
    connect();
    await tick(89999);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(ui.open).not.toHaveBeenCalled();
    expect(unlock).not.toHaveBeenCalled();
    await tick(1);
    resumed();
    expect(remote).toHaveBeenCalledTimes(2);
    expect(unlock).toHaveBeenCalledTimes(1);
  },
);

test("a true rejection still wins if connectivity changes during the site check", async () => {
  start();
  await tick();
  remote.mockImplementationOnce(async () => {
    online = false;
    dispatch("offline");
    return challenge;
  });
  dispatch("nc-site-access-blocked");
  await tick(1001);
  connect();
  await tick(120000);
  expect(remote).toHaveBeenCalledTimes(2);
  expect(lock).toHaveBeenCalledTimes(1);
  protectedView();
});

test("a late account challenge extends a sync gate through the longest server deadline", async () => {
  const old = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  try {
    start();
    await tick();
    let finish!: (res: Response) => void;
    remote.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await tick(120000);
    expect(remote).toHaveBeenCalledTimes(2);
    dispatch("nc-site-access-blocked");
    protectedView();
    const late = response(401);
    late.headers.set("Content-Type", "text/html");
    late.headers.set("Retry-After", "93");
    finish(late);
    await tick(3000);
    dispatch("online");
    dispatch("nc-retry-account");
    dispatch("nc-site-access-blocked");
    await tick(89999);
    expect(remote).toHaveBeenCalledTimes(2);
    expect(lock).not.toHaveBeenCalled();
    protectedView();
    await tick(1);
    expect(remote).toHaveBeenCalledTimes(3);
    expect(unlock).toHaveBeenCalledTimes(1);
    resumed();
  } finally {
    HTMLDialogElement.prototype.showModal = old;
  }
});

test.each([
  [401, grant, "account-denied"],
  [403, grant, "account-denied"],
  [409, grant, "account-invalid"],
  [200, { ...grant, keyTag: "unexpected" }, "account-invalid"],
  [200, { ...grant, id: "another" }, "account-invalid"],
] as const)(
  "an unsafe account response (%i) leaves only a reason category",
  async (status, data, code) => {
    const { readTrace } = await import("../app/account/ui-trace");
    start();
    await tick();
    remote.mockResolvedValueOnce(response(status, data));
    dispatch("nc-check-account");
    await tick();
    protectedView();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(readTrace().split(" ")[0]).toBe(code);
    expect(readTrace()).not.toMatch(/another|fixture|unexpected|account-start/);
  },
);
