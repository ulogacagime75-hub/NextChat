import { jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";

const lock = jest.fn();
jest.unstable_mockModule("@/app/account/vault", () => ({
  CHANGE_KEY: "fixture-epoch",
  LOCK_EVENT: "fixture-vault-error",
  unlock: jest.fn(),
  lock,
  pauseVault: () => jest.fn(),
}));
jest.unstable_mockModule("@/app/components/home", () => ({
  Home: () => <textarea aria-label="fixture chat" />,
}));

test.each([
  "coalesce",
  "slow",
  "revoked",
  "offline",
  "cached",
  "deniedSync",
  "changed",
  "clock",
  "expired",
  "repeated",
  "storage",
])("short return boundaries: %s", async (scenario) => {
  const { AccountGate } = await import("../app/account/gate");
  const undo: Array<() => void> = [];
  function patch(obj: object, key: string, value: unknown) {
    const prop = Object.getOwnPropertyDescriptor(obj, key);
    undo.push(() => {
      if (prop) Object.defineProperty(obj, key, prop);
      else Reflect.deleteProperty(obj, key);
    });
    Object.defineProperty(obj, key, { configurable: true, value });
  }
  lock.mockClear();
  const actions: string[] = [];
  let status = 200;
  let finish: (() => void) | undefined;
  let hold = false;
  patch(window, "isSecureContext", true);
  patch(document, "hidden", false);
  patch(navigator, "onLine", true);
  patch(navigator, "locks", {
    request: async (_: string, fn: () => Promise<unknown>) => fn(),
  });
  if (!AbortSignal.timeout)
    patch(AbortSignal, "timeout", () => new AbortController().signal);
  patch(global, "fetch", async (_: string, init: RequestInit) => {
    actions.push(JSON.parse(String(init.body)).action);
    if (hold)
      await new Promise<void>((r) => {
        finish = r;
      });
    return {
      ok: status === 200,
      status,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ id: "A" }),
    };
  });
  const vis = (hidden: boolean) => {
    patch(document, "hidden", hidden);
    fireEvent(document, new Event("visibilitychange"));
  };
  const root = render(<AccountGate />);
  try {
    const node = await screen.findByRole("textbox");
    jest.useFakeTimers();
    const tick = async (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    if (["slow", "revoked", "expired"].includes(scenario))
      await tick(scenario === "expired" ? 61000 : 25000);
    vis(true);
    expect(document.body.inert).toBe(true);
    await tick(5000);
    if (scenario === "cached") fireEvent(window, new Event("pagehide"));
    if (scenario === "changed")
      localStorage.setItem("fixture-epoch", "locked:other");
    if (scenario === "offline") fireEvent(window, new Event("offline"));
    if (scenario === "clock") jest.setSystemTime(Date.now() - 11000);
    if (scenario === "deniedSync")
      fireEvent(window, new Event("nc-check-account"));
    if (scenario === "revoked") status = 401;
    hold = scenario === "slow";
    vis(false);
    if (
      [
        "expired",
        "cached",
        "deniedSync",
        "offline",
        "changed",
        "clock",
      ].includes(scenario)
    ) {
      expect(document.body.inert).toBe(true);
      if (scenario === "changed") {
        await tick(1);
        expect(lock).toHaveBeenCalled();
      } else {
        await tick(1);
        expect(actions).toEqual(["session", "check"]);
        expect(document.body.inert).toBe(false);
      }
      return;
    }
    expect(document.body.inert).toBe(false);
    expect(screen.getByRole("textbox")).toBe(node);
    await tick(1);
    if (scenario === "revoked") {
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(lock).toHaveBeenCalledTimes(1);
      expect(actions).toEqual(["session", "check"]);
      return;
    }
    if (scenario === "storage") {
      fireEvent(window, new Event("fixture-vault-error"));
      await tick(18000);
      expect(actions).toEqual(["session"]);
      expect(screen.queryByRole("textbox")).toBeNull();
      return;
    }
    if (scenario === "slow") {
      expect(actions).toEqual(["session", "check"]);
      await tick(1510);
      expect(document.body.inert).toBe(true);
      await act(async () => finish!());
      expect(document.body.inert).toBe(false);
      expect(screen.getByRole("textbox")).toBe(node);
      return;
    }
    if (scenario === "repeated") {
      vis(true);
      await tick(6000);
      vis(false);
      expect(document.body.inert).toBe(false);
      await tick(3000);
    } else await tick(9000);
    expect(actions).toEqual(["session"]);
    await tick(1100);
    expect(actions).toEqual(["session", "check"]);
    expect(screen.getByRole("textbox")).toBe(node);
  } finally {
    root.unmount();
    jest.useRealTimers();
    undo.reverse().forEach((fn) => fn());
    document.body.inert = false;
    document.body.style.opacity = "";
    document.documentElement.style.visibility = "";
    localStorage.removeItem("fixture-epoch");
  }
});
