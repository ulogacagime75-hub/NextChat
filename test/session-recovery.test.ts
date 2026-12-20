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
      "Retry-After": "90",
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
