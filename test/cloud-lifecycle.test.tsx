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
  accountStorage: () => ({ getItem: () => "1" }),
  cloudVault: () => box,
  privateRecords: () => null,
}));

function response(
  status = 200,
  headers: Record<string, string> = {},
  rows: unknown[] = [],
) {
  return {
    ok: status === 200,
    status,
    headers: new Headers(headers),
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
function visibility(hidden: boolean) {
  Object.defineProperty(document, "hidden", {
    value: hidden,
    configurable: true,
  });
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
