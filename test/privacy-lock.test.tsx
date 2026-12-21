import { jest } from "@jest/globals";
import { StrictMode } from "react";
import { readTrace, clearTrace, traceUI } from "../app/account/ui-trace";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterLogin,
  loadPrivacy,
  privacyKey,
  setPrivacy,
} from "../app/account/privacy-lock";
import { AccountControls } from "../app/account/controls";
const lock = jest.fn();
const unlock = jest.fn();
const change = "test:account";
jest.unstable_mockModule("@/app/account/vault", () => ({
  CHANGE_KEY: change,
  LOCK_EVENT: "test:storage-fault",
  lock,
  unlock,
}));
jest.unstable_mockModule("@/app/components/home", () => ({
  Home: () => (
    <>
      <AccountControls narrow={false} />
      <textarea aria-label="私人草稿" />
    </>
  ),
}));
const { AccountGate } = await import("../app/account/gate");
const fixture = {
  id: "test-id",
  email: "private@example.invalid",
  vault: "f".repeat(64),
  keyTag: "b".repeat(64),
  sessionTag: "c".repeat(64),
};
const originalFetch = global.fetch;
const originalLocation = Object.getOwnPropertyDescriptor(window, "location")!;
const remote = jest.fn<typeof fetch>();
const tick = async (ms = 1) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
let hidden = false,
  online = true;
const visibility = (next: boolean) => {
  hidden = next;
  fireEvent(document, new Event("visibilitychange"));
};
const start = async () => {
  const view = render(<AccountGate />);
  await tick();
  return view;
};
const settings = () =>
  fireEvent.click(screen.getByRole("button", { name: "本机隐私设置" }));
const choose = (value: string) =>
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
const save = () => fireEvent.click(screen.getByText("保存设置"));
const workspace = () => screen.queryByLabelText("私人草稿");
const checkLocked = () => {
  expect(workspace()).toBeNull();
  expect(document.body.inert).toBe(false);
  expect(document.body.textContent).not.toContain(fixture.email);
  expect(screen.queryByRole("dialog")).toBeNull();
};
beforeEach(() => {
  hidden = false;
  online = true;
  localStorage.clear();
  sessionStorage.clear();
  clearTrace();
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
  global.fetch = remote.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => fixture,
  } as Response);
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  Object.defineProperty(window, "location", originalLocation);
  Reflect.deleteProperty(window, "isSecureContext");
  Reflect.deleteProperty(navigator, "locks");
  delete document.documentElement.dataset.ncPaused;
  localStorage.clear();
  sessionStorage.clear();
  jest.restoreAllMocks();
  jest.clearAllMocks();
  jest.useRealTimers();
});
test("default off, validation of custom delays, disabling persists across reload", async () => {
  const view = await start();
  settings();
  expect(screen.getByRole("combobox")).toHaveValue("off");
  expect(screen.getByText("本页故障诊断")).toBeVisible();
  choose("custom");
  const input = screen.getByRole("spinbutton");
  for (const value of ["0", "-1", "5.2", "1441", ""]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText("保存设置")).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "17" } });
  save();
  expect(loadPrivacy()?.minutes).toBe(17);
  expect(JSON.stringify(localStorage)).not.toContain(fixture.email);
  expect(JSON.stringify(localStorage)).not.toContain(fixture.vault);
  settings();
  choose("off");
  save();
  expect(loadPrivacy()).toBeNull();
  view.unmount();
  await tick(24 * 3600_000);
  await start();
  expect(workspace()).toBeVisible();
});
test.each(["0", "5", "30", "manual"])(
  "privacy locking survives a reload and hides all private DOM: %s",
  async (option) => {
    const view = await start();
    settings();
    if (option === "manual") fireEvent.click(screen.getByText("立即锁定"));
    else {
      choose(option);
      save();
      settings();
      visibility(true);
      await tick(Number(option) * 60_000);
      visibility(false);
    }
    checkLocked();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("heading", { name: "登录 NextChat" }),
    ).toBeVisible();
    expect(localStorage.getItem(change)).toMatch(/^locked:/);
    view.unmount();
    await start();
    checkLocked();
    expect(remote).toHaveBeenCalledTimes(1);
    expect(unlock).toHaveBeenCalledTimes(1);
  },
);
test("real user interaction renews idle period; silent server checks cannot", async () => {
  setPrivacy(5, null);
  await start();
  const input = workspace()!;
  await tick(240_000);
  fireEvent.keyDown(input, { key: "a" });
  await tick(299999);
  expect(input).toBeVisible();
  await tick(1);
  checkLocked();
  expect(remote.mock.calls.length).toBeGreaterThan(1);
});
test("a suspended browser cannot bypass the lock on delayed input", async () => {
  setPrivacy(5, null);
  await start();
  jest.setSystemTime(Date.now() + 600_000);
  fireEvent.click(workspace()!);
  checkLocked();
});
test("zero delay reload requires a one-time login handoff even if pagehide was lost", async () => {
  setPrivacy(0, null);
  localStorage.setItem(change, "active:fresh");
  afterLogin("active:fresh");
  const root = render(
    <StrictMode>
      <AccountGate />
    </StrictMode>,
  );
  await tick();
  expect(workspace()).toBeVisible();
  root.unmount();
  await start();
  checkLocked();
  expect(localStorage.getItem(change)).toMatch(/^locked:/);
  expect(unlock).toHaveBeenCalledTimes(1);
});
test.each(["malformed", "expired", "stale"])(
  "cold policy %s cannot be bypassed by an existing cookie",
  async (scenario) => {
    if (scenario === "malformed") localStorage.setItem(privacyKey, "{}");
    else if (scenario === "expired") {
      setPrivacy(5, null);
      await tick(300000);
    } else setPrivacy(5, "active:old");
    await start();
    checkLocked();
    expect(unlock).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  },
);
test.each(["queued", "replaced", "reloaded"])(
  "offline logout locks now, only retries the old session on reconnection (%s)",
  async (scenario) => {
    const view = await start();
    online = false;
    fireEvent(window, new Event("offline"));
    fireEvent.click(screen.getByText("退出登录"));
    checkLocked();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(change)).toContain(fixture.sessionTag);
    expect(JSON.stringify(localStorage)).not.toContain(fixture.vault);
    if (scenario === "replaced")
      localStorage.setItem(change, "active:new-account");
    if (scenario === "reloaded") {
      view.unmount();
      await start();
    }
    online = true;
    fireEvent(window, new Event("online"));
    await tick();
    checkLocked();
    if (scenario === "replaced") {
      expect(remote).toHaveBeenCalledTimes(1);
      expect(localStorage.getItem(change)).toBe("active:new-account");
    } else {
      expect(remote).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(remote.mock.calls[1][1]?.body))).toEqual({
        action: "logout",
        sessionTag: fixture.sessionTag,
      });
      expect(localStorage.getItem(change)).toMatch(/^locked:[^:]+$/);
      expect(screen.getByLabelText("密码")).toBeVisible();
    }
  },
);

test("overdue offline lease reopens once when visible and online, with a fresh server check required", async () => {
  const reload = jest.fn();
  const location = window.location;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...location, reload },
  });
  await start();
  online = false;
  fireEvent(window, new Event("offline"));
  visibility(true);
  await tick(24 * 3600_000);
  checkLocked();
  expect(lock).toHaveBeenCalledTimes(1);
  visibility(false);
  expect(reload).not.toHaveBeenCalled();
  online = true;
  fireEvent(window, new Event("online"));
  fireEvent(window, new Event("online"));
  visibility(false);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(unlock).toHaveBeenCalledTimes(1);
});
test.each(["explicit", "logout", "storage", "revoked"])(
  "account transition clears diagnostic history, ordinary hide preserves it (%s)",
  async (reason) => {
    await start();
    traceUI("slow");
    visibility(true);
    visibility(false);
    await tick();
    expect(readTrace()).toContain("slow");
    if (reason === "explicit") {
      settings();
      fireEvent.click(screen.getByText("立即锁定"));
    } else if (reason === "storage")
      fireEvent(window, new StorageEvent("storage", { key: change }));
    else if (reason === "revoked")
      fireEvent(window, new Event("nc-account-revoked"));
    else fireEvent.click(screen.getByText("退出登录"));
    await tick();
    checkLocked();
    expect(readTrace()).not.toContain("slow");
  },
);
test("fresh password login discards old trace and navigation, requests a new document", async () => {
  const reload = jest.fn();
  const location = window.location;
  window.history.replaceState(null, "", "/#/chat");
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...location, reload },
  });
  localStorage.setItem(change, "locked:fixture");
  await start();
  traceUI("reader");
  fireEvent.change(screen.getByLabelText("邮箱"), {
    target: { value: fixture.email },
  });
  fireEvent.change(screen.getByLabelText("密码"), {
    target: { value: "private password" },
  });
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
  await tick();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(location.hash).toBe("");
  expect(readTrace()).not.toContain("reader");
  expect(unlock).not.toHaveBeenCalled();
  expect(JSON.stringify(localStorage)).not.toContain("private password");
});
test.each(["quota", "denied"])(
  "logout still clears private UI under storage failure (%s)",
  async (reason) => {
    localStorage.setItem(change, "active:initial");
    await start();
    const write = Storage.prototype.setItem;
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === change && reason === "denied")
        throw new DOMException("unavailable", "SecurityError");
      if (key === change && value.length > 14)
        throw new DOMException("full", "QuotaExceededError");
      return write.call(this, key, value);
    });
    if (reason === "quota") {
      online = false;
      fireEvent(window, new Event("offline"));
    }
    fireEvent.click(screen.getByText("退出登录"));
    await tick();
    checkLocked();
    if (reason === "quota") {
      expect(localStorage.getItem(change)).toBe("locked:");
      expect(remote).toHaveBeenCalledTimes(1);
      online = true;
      fireEvent.click(screen.getByText("退出登录"));
      await tick();
    }
    expect(remote).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(remote.mock.calls[1][1]?.body))).toEqual({
      action: "logout",
      sessionTag: fixture.sessionTag,
    });
    expect(screen.getByLabelText("密码")).toBeVisible();
  },
);

test("manual site verification gives feedback and never loops or reloads offline", async () => {
  const reload = jest.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, reload },
  });
  remote.mockResolvedValue({ ok: false, status: 401 } as Response);
  render(<AccountGate />);
  expect(screen.getByRole("heading")).toHaveTextContent("正在验证身份");
  await tick(1100);
  expect(screen.getByRole("heading")).toHaveTextContent("请验证站点访问权限");
  checkLocked();
  expect(remote).toHaveBeenCalledTimes(2);
  expect(readTrace()).toMatch(/account-start[\s\S]*site-retry[\s\S]*site-stop/);
  expect(readTrace()).not.toContain(fixture.id);
  online = false;
  const retry = screen.getByRole("button", { name: "重新检查" });
  fireEvent.click(retry);
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("离线");
  online = true;
  fireEvent.click(retry);
  expect(retry).toBeDisabled();
  expect(retry).toHaveTextContent("正在重新打开");
  fireEvent.click(retry);
  expect(reload).toHaveBeenCalledTimes(1);
  await tick(25000);
  expect(retry).toBeEnabled();
  expect(reload).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(2);
  checkLocked();
});
