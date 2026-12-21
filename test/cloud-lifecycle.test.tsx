import { jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { create } from "zustand";
import type { ChatSession } from "../app/store/chat";

const mockSessions = ["a", "b"].map(
  (id) => ({ id, topic: id, messages: [] }) as unknown as ChatSession,
);
const store = create(() => ({
  sessions: mockSessions,
  currentSessionIndex: 0,
  viewEpoch: 0,
  hiddenCloudIds: [] as string[],
  _hasHydrated: true,
}));
jest.unstable_mockModule("@/app/store/chat", () => ({
  useChatStore: store,
  createEmptySession: () => mockSessions[0],
}));
const box = { owner: "fixture", active: jest.fn(() => true) };
jest.unstable_mockModule("@/app/account/vault", () => ({
  CHANGE_KEY: "test:recovery",
  LOCK_EVENT: "test:locked",
  lock: jest.fn(),
  unlock: jest.fn(),
  accountStorage: () => ({ getItem: () => "1" }),
  cloudVault: () => box,
  privateRecords: () => null,
}));
jest.unstable_mockModule("@/app/components/home", () => ({ Home: () => null }));

function response(
  status = 200,
  headers: Record<string, string> = {},
  rows: unknown[] = [],
) {
  return {
    ok: status === 200,
    status,
    headers: new Headers({ "Content-Type": "application/json", ...headers }),
    json: async () => ({ rows }),
  } as Response;
}
const tick = async (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
const dispatch = (event: string) => fireEvent(window, new Event(event));
const check = jest.fn(),
  revoked = jest.fn();
const mock = jest.fn<typeof fetch>();
const originalFetch = global.fetch;
const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
const originalShow = HTMLDialogElement.prototype.showModal;
function hiddenState(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    value: hidden,
    configurable: true,
  });
}
function visibility(hidden: boolean) {
  hiddenState(hidden);
  fireEvent(document, new Event("visibilitychange"));
}

beforeEach(() => {
  jest.useFakeTimers();
  global.fetch = mock.mockReset().mockImplementation(async () => response());
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  visibility(false);
  box.active.mockReturnValue(true);
  check.mockClear();
  revoked.mockClear();
  window.addEventListener("nc-check-account", check);
  window.addEventListener("nc-account-revoked", revoked);
  store.setState({
    sessions: mockSessions,
    currentSessionIndex: 0,
    viewEpoch: 0,
  });
});
afterEach(() => {
  window.removeEventListener("nc-check-account", check);
  window.removeEventListener("nc-account-revoked", revoked);
  delete document.documentElement.dataset.ncPaused;
  if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
  else Reflect.deleteProperty(document, "hidden");
  HTMLDialogElement.prototype.showModal = originalShow;
  global.fetch = originalFetch;
  document.body.inert = false;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function setup() {
  const { CloudProvider, CloudControls } = await import(
    "../app/account/cloud-controls"
  );
  render(
    <CloudProvider>
      <CloudControls narrow={false} />
    </CloudProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /云同步 ·/ }));
}

test("delayed heads on hide, offline recovery and a stale 403 must not trigger a false recheck", async () => {
  let done!: (r: Response) => void;
  mock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  await setup();
  await tick(200);
  expect(mock).toHaveBeenCalledTimes(1);
  const signal = mock.mock.calls[0][1]?.signal;
  visibility(true);
  expect(signal?.aborted).toBe(true);
  await act(async () => done(response()));
  visibility(false);
  dispatch("online");
  await tick(15000);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(check).not.toHaveBeenCalled();
  mock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  dispatch("nc-account-ready");
  await tick(200);
  expect(mock).toHaveBeenCalledTimes(2);
  dispatch("offline");
  dispatch("nc-account-ready");
  await tick(200);
  await act(async () => done(response(403)));
  expect(mock).toHaveBeenCalledTimes(3);
  expect(check).not.toHaveBeenCalled();
  expect(revoked).not.toHaveBeenCalled();
});

test("an account pause can predate mounting and only an authorized wake enables I/O", async () => {
  document.documentElement.dataset.ncPaused = "1";
  await setup();
  expect(screen.getByText("查看历史版本")).toBeDisabled();
  dispatch("online");
  dispatch("nc-account-ready");
  await tick(90001);
  expect(mock).not.toHaveBeenCalled();
  delete document.documentElement.dataset.ncPaused;
  dispatch("nc-account-ready");
  dispatch("nc-account-ready");
  await tick(210);
  expect(mock).toHaveBeenCalledTimes(1);
  dispatch("nc-account-paused");
  expect(screen.getByText("立即同步")).toBeDisabled();
  await tick(90001);
  expect(mock).toHaveBeenCalledTimes(1);
});

test("selection changes and heartbeat notifications trigger no scans; a content event still schedules one", async () => {
  await setup();
  await tick(200);
  expect(mock).toHaveBeenCalledTimes(1);
  act(() => {
    for (let i = 1; i <= 12; i++)
      store.setState({ currentSessionIndex: i % 2, viewEpoch: i });
  });
  dispatch("nc-account-ready");
  await tick(6000);
  expect(mock).toHaveBeenCalledTimes(1);
  // Some existing edits notify with the same mutable sessions reference.
  act(() => {
    store.setState({ sessions: store.getState().sessions });
  });
  await tick(2500);
  expect(mock).toHaveBeenCalledTimes(2);
});

test.each([
  ["history", 401, false],
  ["history", 403, true],
  ["heads", 403, true],
  ["heads", 403, false],
  ["read", 403, true],
] as const)(
  "%s distinguishes %i with revoked=%s",
  async (op, status, confirmed) => {
    await setup();
    const denial = response(
      status,
      confirmed ? { "X-NextChat-Revoked": "1" } : {},
    );
    if (op === "read")
      mock.mockResolvedValueOnce(
        response(200, {}, [
          { id: "a", kind: "auto", rev: 1, created_at: "2026-12-20T00:00:00Z" },
        ]),
      );
    mock.mockResolvedValueOnce(denial);
    if (op === "heads") await tick(200);
    else {
      fireEvent.click(screen.getByText("查看历史版本"));
      await tick(1);
      if (op === "read") {
        fireEvent.click(screen.getByText(/自动 · 第 1 版/));
        await tick(1);
      }
    }
    expect(check).toHaveBeenCalledTimes(confirmed ? 0 : 1);
    expect(revoked).toHaveBeenCalledTimes(confirmed ? 1 : 0);
  },
);

test("cooldown follows Retry-After and a timeout remains local", async () => {
  mock.mockResolvedValueOnce(response(429, { "Retry-After": "95" }));
  await setup();
  await tick(200);
  dispatch("nc-account-paused");
  dispatch("nc-account-ready");
  fireEvent.click(screen.getByText("查看历史版本"));
  await tick(94999);
  expect(mock).toHaveBeenCalledTimes(1);
  mock.mockRejectedValueOnce(new DOMException("network delay", "TimeoutError"));
  await tick(1);
  expect(mock).toHaveBeenCalledTimes(2);
  expect(check).not.toHaveBeenCalled();
  expect(revoked).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a late, confirmed revocation only applies to its original live vault (active=%s)",
  async (active) => {
    let done!: (r: Response) => void;
    mock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    await setup();
    await tick(200);
    visibility(true);
    box.active.mockReturnValue(active);
    await act(async () => done(response(401, { "X-NextChat-Revoked": "1" })));
    expect(check).not.toHaveBeenCalled();
    expect(revoked).toHaveBeenCalledTimes(active ? 1 : 0);
  },
);
test("actual 30 second transport abort retries without requesting a new sign-in", async () => {
  mock.mockImplementationOnce(
    (_, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      }),
  );
  await setup();
  await tick(30200);
  expect(mock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(check).not.toHaveBeenCalled();
  expect(revoked).not.toHaveBeenCalled();
  await tick(3000);
  expect(mock).toHaveBeenCalledTimes(2);
});

test.each(["AVN", "ANV", "VAN", "VNA", "NAV", "NVA"])(
  "one wake only after account, view and network are all ready (%s)",
  async (order) => {
    let online = true;
    jest.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    await setup();
    await tick(200);
    expect(mock).toHaveBeenCalledTimes(1);
    online = false;
    document.body.inert = true;
    document.documentElement.dataset.ncPaused = "1";
    dispatch("nc-account-paused");
    dispatch("offline");
    const signal = (event: string) => {
      if (event === "A") {
        delete document.documentElement.dataset.ncPaused;
        dispatch("nc-account-ready");
      } else if (event === "V") {
        document.body.inert = false;
        dispatch("nc-view-restored");
      } else {
        online = true;
        dispatch("online");
      }
    };
    signal(order[0]);
    signal(order[1]);
    await tick(5000);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("立即同步")).toBeDisabled();
    signal(order[2]);
    await tick(200);
    for (let i = 0; i < 10; i++) for (const event of order) signal(event);
    await tick(5000);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("立即同步")).toBeEnabled();
  },
);

test("a delayed sync offers a retry that starts at heads and clears on success", async () => {
  const { clearTrace, readTrace } = await import("../app/account/ui-trace");
  clearTrace();
  for (let i = 0; i < 3; i++) mock.mockResolvedValueOnce(response(503));
  await setup();
  await tick(9200);
  expect(mock).toHaveBeenCalledTimes(3);
  expect(readTrace().match(/sync-\w+/g)).toEqual([
    "sync-wake",
    "sync-check",
    "sync-failed",
    "sync-delay",
  ]);
  expect(screen.getByText(/多次同步未完成/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("重试同步"));
  await tick(1);
  expect(mock).toHaveBeenCalledTimes(4);
  expect(JSON.parse(String(mock.mock.calls[3][1]?.body)).op).toBe("heads");
  expect(screen.queryByText(/多次同步未完成/)).not.toBeInTheDocument();
  expect(check).not.toHaveBeenCalled();
});

describe("real account controller and cloud provider", () => {
  const proof = {
    id: "fixture",
    cloud: true,
    sessionTag: "c".repeat(64),
    keyTag: "d".repeat(64),
  };
  const locked = jest.fn();
  let session: ReturnType<
    typeof import("../app/account/live-session").liveSession
  >;
  let online = true;
  const calls = (path: string) =>
    mock.mock.calls.filter(([url]) => url === path).length;
  const heads = () => calls("/api/account/sync");
  const checks = () => calls("/api/account");
  const connect = () => {
    online = true;
    dispatch("online");
  };
  const resume = () => fireEvent(document, new Event("resume"));
  beforeEach(async () => {
    const { liveSession } = await import("../app/account/live-session");
    localStorage.clear();
    locked.mockClear();
    online = true;
    jest.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: async (
          _: string,
          fn: unknown,
          writer?: (lock: object) => Promise<void>,
        ) => (writer ? writer({}) : (fn as () => Promise<void>)()),
      },
    });
    mock.mockImplementation(async (url) => {
      if (url === "/api/account/sync") return response();
      if (url !== "/api/account") throw Error("unexpected transport");
      return { ...response(), json: async () => proof } as Response;
    });
    session = liveSession({
      open: jest.fn(),
      waiting: jest.fn(),
      privacy: jest.fn(),
      lock: locked,
    });
    await tick(10);
    await setup();
    await tick(250);
    expect(heads()).toBe(1);
    expect(checks()).toBe(1);
  });
  afterEach(async () => {
    const { reveal } = await import("../app/account/live-session");
    act(() => session.retire());
    reveal();
    Reflect.deleteProperty(window, "isSecureContext");
    Reflect.deleteProperty(navigator, "locks");
    localStorage.clear();
  });

  test.each([
    "resume-first",
    "online-first",
    "hidden-online",
    "touch",
    "missing",
  ])(
    "long suspension then %s resumes periodic sync without a second hide/show",
    async (order) => {
      visibility(true);
      online = false;
      dispatch("offline");
      // Simulate mobile sleep, including a stopped monotonic timer.
      jest.setSystemTime(Date.now() + 60 * 60 * 1000);
      await tick(1500);
      expect(heads()).toBe(1);
      expect(checks()).toBe(1);
      if (order === "hidden-online") connect();
      hiddenState(false);
      if (order === "resume-first") resume();
      if (order === "missing") online = true;
      else if (order !== "hidden-online") connect();
      await tick(500);
      if (order === "touch") dispatch("pointerdown");
      if (order === "online-first" || order === "hidden-online") resume();
      await tick(5000);
      expect(document.body.inert).toBe(false);
      expect(locked).not.toHaveBeenCalled();
      expect(screen.getByText("立即同步")).toBeEnabled();
      expect(heads()).toBe(2);
      await tick(300000);
      expect(checks()).toBeGreaterThanOrEqual(4);
      expect(heads()).toBe(5);
    },
  );

  test("a failed account check can retry safely while sync stays disabled", async () => {
    mock.mockRejectedValueOnce(new TypeError("network"));
    dispatch("nc-check-account");
    await tick(1);
    expect(screen.getByText("立即同步")).toBeDisabled();
    fireEvent.click(screen.getByText("核验并重试"));
    await tick(220);
    expect(checks()).toBe(3);
    expect(heads()).toBe(2);
    expect(screen.getByText("立即同步")).toBeEnabled();
    expect(locked).not.toHaveBeenCalled();
  });

  test("sync site challenge conceals until revalidation and respects denial backoff", async () => {
    mock.mockResolvedValueOnce(response(401, { "Content-Type": "text/html" }));
    fireEvent.click(screen.getByText("立即同步"));
    await tick(1);
    expect(mock.mock.calls.at(-1)?.[1]?.redirect).toBe("manual");
    expect(document.body.inert).toBe(true);
    expect(document.documentElement.dataset.ncPaused).toBe("1");
    expect(check).not.toHaveBeenCalled();
    expect(revoked).not.toHaveBeenCalled();
    await tick(2998);
    expect(heads()).toBe(2);
    expect(checks()).toBe(2);
    expect(document.body.inert).toBe(false);
    await tick(1);
    expect(heads()).toBe(3);
    expect(locked).not.toHaveBeenCalled();
  });

  test("a redirect followed by a repeated access challenge never resumes sync", async () => {
    mock
      .mockResolvedValueOnce(response(302))
      .mockResolvedValueOnce(response(401, { "Content-Type": "text/html" }));
    fireEvent.click(screen.getByText("立即同步"));
    await tick(1500);
    expect(locked).toHaveBeenCalledTimes(1);
    connect();
    resume();
    await tick(180000);
    expect(checks()).toBe(2);
    expect(heads()).toBe(2);
  });

  test("a site denial arriving after hide withholds a fresh local view until verified", async () => {
    let denied!: (res: Response) => void;
    let verify!: (res: Response) => void;
    mock
      .mockImplementationOnce(() => new Promise((done) => (denied = done)))
      .mockImplementationOnce(() => new Promise((done) => (verify = done)));
    fireEvent.click(screen.getByText("立即同步"));
    const request = mock.mock.calls.at(-1)?.[1];
    visibility(true);
    expect(request?.signal?.aborted).toBe(true);
    const late = response(401);
    late.headers.delete("Content-Type");
    await act(async () => denied(late));
    visibility(false);
    resume();
    await tick(1500);
    expect(document.body.inert).toBe(true);
    expect(document.documentElement.dataset.ncPaused).toBe("1");
    expect(checks()).toBe(2);
    expect(heads()).toBe(2);
    await act(async () =>
      verify({ ...response(), json: async () => proof } as Response),
    );
    expect(document.body.inert).toBe(false);
    await tick(1499);
    expect(heads()).toBe(2);
    await tick(1);
    expect(heads()).toBe(3);
    expect(locked).not.toHaveBeenCalled();
  });

  test.each([60, 85])(
    "repeated sync-only challenges wait %d seconds even after a valid account check",
    async (seconds) => {
      const html = response(401, { "Content-Type": "text/html" });
      mock.mockResolvedValueOnce(html);
      fireEvent.click(screen.getByText("立即同步"));
      await tick(2999);
      if (seconds > 60) html.headers.set("Retry-After", String(seconds));
      mock.mockResolvedValueOnce(html);
      await tick(1001);
      expect(document.body.inert).toBe(false);
      expect(checks()).toBe(3);
      expect(heads()).toBe(3);
      expect(screen.getByText(/多次同步未完成/)).toBeInTheDocument();
      fireEvent.click(screen.getByText("重试同步"));
      await tick(seconds * 1000 - 1001);
      expect(heads()).toBe(3);
      expect(checks()).toBe(3);
      await tick(1);
      expect(heads()).toBe(4);
      expect(screen.queryByText(/多次同步未完成/)).not.toBeInTheDocument();
      expect(locked).not.toHaveBeenCalled();
    },
  );

  test("user retry during account cooldown waits for server permission", async () => {
    mock.mockResolvedValueOnce(response(429, { "Retry-After": "67" }));
    dispatch("nc-check-account");
    await tick(1);
    fireEvent.click(screen.getByText("核验并重试"));
    await tick(66998);
    expect(checks()).toBe(2);
    expect(heads()).toBe(1);
    await tick(201);
    expect(checks()).toBe(3);
    expect(heads()).toBe(2);
    expect(locked).not.toHaveBeenCalled();
  });
});

test("an idle foreground poll keeps the last clean badge until an edit occurs", async () => {
  const { CloudProvider, CloudControls } = await import(
    "../app/account/cloud-controls"
  );
  render(
    <CloudProvider>
      <CloudControls narrow />
    </CloudProvider>,
  );
  await tick(200);
  const badge = screen.getByRole("button", { name: /云同步 ·/ });
  expect(badge).toHaveTextContent("已同步");
  let done!: (r: Response) => void;
  mock.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
  await tick(90000);
  expect(mock).toHaveBeenCalledTimes(2);
  expect(badge).toHaveTextContent("已同步");
  expect(badge.title).toContain("核对");
  act(() => store.setState({ sessions: store.getState().sessions }));
  expect(badge).not.toHaveTextContent("已同步");
  await act(async () => done(response()));
  expect(badge).toHaveTextContent("待同步");
  await tick(2500);
  expect(badge).toHaveTextContent("已同步");
  dispatch("nc-account-paused");
  expect(badge).toHaveTextContent("已暂停");
});
