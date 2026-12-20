import { jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const lock = jest.fn();
const unlock = jest.fn();
const resume = jest.fn();
const pauseVault = jest.fn(() => resume);
jest.unstable_mockModule("@/app/account/vault", () => ({
  CHANGE_KEY: "fixture-account",
  LOCK_EVENT: "fixture-vault-error",
  lock,
  unlock,
  pauseVault,
}));
jest.unstable_mockModule("@/app/components/home", () => ({
  Home: () => <div>fixture workspace</div>,
}));

test.each([
  "lost",
  "timeout",
  "interruptedBody",
  "serverBusy",
  "malformed",
  "revoked",
  "epoch",
  "storage",
  "late",
  "limited",
  "access",
  "switch",
  "faultDuringSave",
  "forbidden",
  "invalid",
])("foreground verification and isolation: %s", async (scenario) => {
  lock.mockClear();
  unlock.mockClear();
  resume.mockClear();
  pauseVault.mockClear();
  const { AccountGate } = await import("../app/account/gate");
  const originals = [
    [window, "isSecureContext"],
    [navigator, "locks"],
    [document, "hidden"],
    [global, "fetch"],
    [AbortSignal, "timeout"],
  ] as const;
  const restore = originals.map(([obj, name]) => {
    const descriptor = Object.getOwnPropertyDescriptor(obj, name);
    return () => {
      if (descriptor) Object.defineProperty(obj, name, descriptor);
      else Reflect.deleteProperty(obj, name);
    };
  });
  const actions: string[] = [];
  if (!AbortSignal.timeout)
    Object.defineProperty(AbortSignal, "timeout", {
      configurable: true,
      value: () => new AbortController().signal,
    });
  let hidden = false;
  const save = jest.fn();
  let resolveLate: ((response: Response) => void) | undefined;
  const success = (id = "fixture") =>
    ({
      ok: true,
      status: 200,
      json: async () => ({ ...identity, id }),
    }) as Response;
  const identity = {
    id: "fixture",
    email: "fixture@example.invalid",
    cloud: true,
    keyTag: "a".repeat(64),
    sessionTag: "b".repeat(64),
  };
  const fetchMock = jest.fn<typeof fetch>(async (_, options) => {
    actions.push(JSON.parse(String(options?.body)).action);
    if (scenario === "access" && actions.length >= 3)
      return {
        ok: false,
        status: 403,
        headers: new Headers({ "Content-Type": "text/html" }),
      } as Response;
    if (actions.length === 3) {
      if (scenario === "serverBusy")
        return { ok: false, status: 502 } as Response;
      if (scenario === "timeout")
        throw new DOMException("timeout", "TimeoutError");
      if (scenario === "interruptedBody" || scenario === "malformed")
        return {
          ...success(),
          json: async () => {
            if (scenario === "interruptedBody")
              throw new TypeError("disconnected");
            throw new SyntaxError("not JSON");
          },
        } as Response;
      if (scenario === "forbidden" || scenario === "invalid")
        return {
          ok: false,
          status: scenario === "forbidden" ? 403 : 401,
          headers: new Headers({ "Content-Type": "application/json" }),
          json: async () => ({}),
        } as Response;
      if (scenario === "limited") return { ok: false, status: 429 } as Response;
      if (scenario === "late")
        return new Promise<Response>((resolve) => {
          resolveLate = resolve;
        });
      if (scenario === "switch") return { ok: false, status: 503 } as Response;
      throw new TypeError("network unavailable");
    }
    if (actions.length === 4 && scenario === "switch")
      return success("another");
    if (actions.length === 4 && scenario === "revoked")
      return {
        ok: false,
        status: 401,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({}),
      } as Response;
    return success();
  });
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (_: string, ...args: unknown[]) => {
        const callback = args.at(-1) as (held: object) => Promise<void>;
        return callback({});
      },
    },
  });
  window.addEventListener("nc-save-draft", save);
  global.fetch = fetchMock;
  // A long return checks silently while the existing lease is valid.
  const realNow = Date.now;
  let elapsed = 0;
  const clock = jest
    .spyOn(Date, "now")
    .mockImplementation(() => realNow() + elapsed);
  const visibility = (next: boolean) => {
    if (!next) elapsed += 120000;
    hidden = next;
    fireEvent(document, new Event("visibilitychange"));
  };
  const root = document.documentElement.style;
  const previous = root.visibility;
  const view = render(<AccountGate />);
  try {
    expect(await screen.findByText("fixture workspace")).toBeVisible();
    visibility(true);
    expect(root.visibility).toBe("hidden");
    expect(save).toHaveBeenCalledTimes(1);
    visibility(false);
    expect(root.visibility).toBe("");
    await waitFor(() => expect(actions).toHaveLength(2));
    expect(screen.getByText("fixture workspace")).toBeVisible();
    if (scenario === "storage") {
      fireEvent(window, new Event("fixture-vault-error"));
    } else {
      if (scenario === "faultDuringSave")
        save.mockImplementationOnce(() =>
          window.dispatchEvent(new Event("fixture-vault-error")),
        );
      visibility(true);
      visibility(false);
      expect(root.visibility).toBe("");
    }
    if (scenario === "late") {
      await waitFor(() => expect(resolveLate).toBeDefined());
      visibility(true);
      visibility(false);
      expect(document.body.inert).toBe(false);
      resolveLate!(success());
      await waitFor(() => expect(actions).toHaveLength(4));
      expect(actions).toEqual(["session", "check", "check", "check"]);
      expect(lock).not.toHaveBeenCalled();
      return;
    }
    if (
      [
        "lost",
        "interruptedBody",
        "timeout",
        "serverBusy",
        "epoch",
        "revoked",
        "switch",
      ].includes(scenario)
    ) {
      await screen.findByText(/正在自动重试/);
      expect(pauseVault).not.toHaveBeenCalled();
      const workspace = screen.getByText("fixture workspace");
      expect(workspace).toBeVisible();
      expect(document.body.inert).toBe(false);
      expect(document.documentElement.dataset.ncPaused).toBe("1");
      if (scenario === "epoch") {
        fireEvent(
          window,
          new StorageEvent("storage", { key: "fixture-account" }),
        );
        expect(screen.getByRole("alert")).toHaveTextContent("登录状态已变化");
      } else if (scenario !== "switch" && scenario !== "revoked") {
        await waitFor(
          () =>
            expect(document.documentElement.dataset.ncPaused).toBeUndefined(),
          {
            timeout: 3000,
          },
        );
        expect(document.body.inert).toBe(false);
        expect(screen.getByText("fixture workspace")).toBe(workspace);
        expect(workspace).toBeVisible();
        expect(actions).toEqual(["session", "check", "check", "check"]);
        expect(lock).not.toHaveBeenCalled();
        expect(unlock).toHaveBeenCalledTimes(1);
        return;
      }
    }
    if (scenario === "limited") {
      expect(await screen.findByText(/过于频繁/)).toBeVisible();
      expect(screen.getByText("fixture workspace")).toBeVisible();
      expect(document.documentElement.dataset.ncPaused).toBe("1");
      expect(lock).not.toHaveBeenCalled();
      return;
    }
    expect(
      await screen.findByText(
        scenario === "access" ? "请验证站点访问权限" : "私人空间已锁定",
        {},
        { timeout: 3000 },
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "重新检查" })).toBeVisible();
    expect(screen.queryByText("fixture workspace")).toBeNull();
    expect(resume).not.toHaveBeenCalled();
    if (scenario === "malformed")
      expect(screen.getByRole("alert")).toHaveTextContent("无法安全打开");
    if (scenario === "switch" || scenario === "revoked") {
      await screen.findByText(/未能确认原账号/, {}, { timeout: 3000 });
      expect(actions).toEqual(["session", "check", "check", "check"]);
    } else {
      if (scenario === "storage" || scenario === "faultDuringSave")
        expect(screen.getByRole("alert")).toHaveTextContent("本机数据");
      if (scenario === "access")
        expect(screen.getByRole("alert")).toHaveTextContent("站点访问权限");
      expect(actions).toEqual(
        scenario === "storage" || scenario === "faultDuringSave"
          ? ["session", "check"]
          : scenario === "access"
          ? ["session", "check", "check", "check"]
          : ["session", "check", "check"],
      );
    }
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
    view.unmount();
    root.visibility = previous;
    document.body.inert = false;
    document.body.style.opacity = "";
    delete document.documentElement.dataset.ncPaused;
    window.removeEventListener("nc-save-draft", save);
    restore.forEach((fn) => fn());
  }
});
