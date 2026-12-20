import { jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const lock = jest.fn();
const unlock = jest.fn();
jest.unstable_mockModule("@/app/account/vault", () => ({
  CHANGE_KEY: "fixture-account",
  LOCK_EVENT: "fixture-vault-error",
  lock,
  unlock,
}));
jest.unstable_mockModule("@/app/components/home", () => ({
  Home: () => <div>fixture workspace</div>,
}));

test("foreground revalidation conceals the workspace and locks on a lost response", async () => {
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
  const identity = {
    id: "fixture",
    email: "fixture@example.invalid",
    cloud: true,
  };
  const fetchMock = jest.fn<typeof fetch>(async (_, options) => {
    actions.push(JSON.parse(String(options?.body)).action);
    if (actions.length === 3) throw new TypeError("network unavailable");
    return { ok: true, status: 200, json: async () => identity } as Response;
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
  const visibility = (next: boolean) => {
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
    expect(root.visibility).toBe("hidden");
    await waitFor(() => expect(root.visibility).toBe(""));
    expect(screen.getByText("fixture workspace")).toBeVisible();
    visibility(true);
    visibility(false);
    expect(root.visibility).toBe("hidden");
    expect(await screen.findByText("私人空间已锁定")).toBeVisible();
    expect(screen.getByRole("button", { name: "重新检查" })).toBeVisible();
    expect(screen.queryByText("fixture workspace")).toBeNull();
    expect(actions).toEqual(["session", "check", "check"]);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    root.visibility = previous;
    window.removeEventListener("nc-save-draft", save);
    restore.forEach((fn) => fn());
  }
});
