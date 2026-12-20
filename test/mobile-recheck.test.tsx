import { jest } from "@jest/globals";
import { useRef } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { accountStorage, cloudVault } from "../app/account/vault";
import { useChatDraft } from "../app/components/use-chat-draft";
import { useChatPosition } from "../app/components/use-chat-position";

function Fixture() {
  const [draft, setDraft] = useChatDraft("same-chat", accountStorage());
  const ref = useRef<HTMLDivElement>(null);
  useChatPosition(ref);
  return (
    <div ref={ref} data-testid="conversation">
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} />
    </div>
  );
}
jest.unstable_mockModule("@/app/components/home", () => ({ Home: Fixture }));

test("retain the same chat, writer, draft and position through lock screen, offline return and a failed fetch", async () => {
  const { AccountGate } = await import("../app/account/gate");
  const fixture = {
    id: "00000000-0000-4000-8000-000000000022",
    email: "fixture@example.invalid",
    vault: "be".repeat(32),
    cloud: true,
    keyTag: "a".repeat(64),
    sessionTag: "b".repeat(64),
  };
  const originals = [
    [window, "isSecureContext"],
    [navigator, "locks"],
    [document, "hidden"],
    [navigator, "onLine"],
    [AbortSignal, "timeout"],
    [global, "fetch"],
  ] as const;
  const restore = originals.map(([obj, key]) => {
    const before = Object.getOwnPropertyDescriptor(obj, key);
    return () => {
      if (before) Object.defineProperty(obj, key, before);
      else Reflect.deleteProperty(obj, key);
    };
  });
  let hidden = false,
    online = true,
    claimed = 0,
    released = 0,
    drop = false,
    deny = false;
  const actions: string[] = [];
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: async (name: string, ...args: unknown[]) => {
        const writer = name.startsWith("nc-writer:");
        if (writer) claimed++;
        const callback = args.at(-1) as (lock: object) => Promise<unknown>;
        try {
          return await callback({});
        } finally {
          if (writer) released++;
        }
      },
    },
  });
  if (!AbortSignal.timeout)
    Object.defineProperty(AbortSignal, "timeout", {
      configurable: true,
      value: () => new AbortController().signal,
    });
  global.fetch = jest.fn<typeof fetch>(async (_, opt) => {
    const action = JSON.parse(String(opt?.body)).action;
    actions.push(action);
    if (drop) {
      drop = false;
      throw new TypeError("disconnected");
    }
    return {
      status: deny ? 401 : 200,
      ok: !deny,
      headers: new Headers({ "Content-Type": "application/json" }),
      json: async () =>
        deny
          ? {}
          : action === "session"
          ? fixture
          : {
              id: fixture.id,
              keyTag: fixture.keyTag,
              sessionTag: fixture.sessionTag,
            },
    } as Response;
  });
  const now = Date.now;
  let elapsed = 0;
  const clock = jest
    .spyOn(Date, "now")
    .mockImplementation(() => now() + elapsed);
  const vis = (v: boolean) => {
    if (!v) elapsed += 120000;
    hidden = v;
    fireEvent(document, new Event("visibilitychange"));
  };
  const view = render(<AccountGate />);
  try {
    const input = await screen.findByRole("textbox");
    const node = screen.getByTestId("conversation");
    const box = cloudVault()!;
    Object.defineProperties(node, {
      scrollHeight: { value: 2400, configurable: true },
      clientHeight: { value: 320 },
    });
    node.scrollTop = 710;
    fireEvent.change(input, { target: { value: "仅本机中文草稿 📝" } });
    const shown = async () => {
      await waitFor(() => expect(document.body.inert).toBe(false), {
        timeout: 2500,
      });
      expect(screen.getByRole("textbox")).toBe(input);
      expect(input).toHaveValue("仅本机中文草稿 📝");
      expect(input).toBeVisible();
      expect(cloudVault()).toBe(box);
      expect(claimed).toBe(1);
      expect(released).toBe(0);
    };
    const masked = () => {
      expect(document.body.inert).toBe(true);
      const shortcut = jest.fn();
      window.addEventListener("keydown", shortcut);
      fireEvent.keyDown(document, { key: "Enter" });
      window.removeEventListener("keydown", shortcut);
      expect(shortcut).not.toHaveBeenCalled();
      expect(input).not.toBeVisible();
      expect(screen.queryByText("私人空间已锁定")).toBeNull();
    };
    vis(true);
    masked();
    expect(accountStorage().getItem("same-chat")).toBe("仅本机中文草稿 📝");
    node.scrollTop = 0;
    vis(false);
    fireEvent(window, new Event("online"));
    vis(false);
    await shown();
    expect(actions).toEqual(["session", "check"]);
    expect(node.scrollTop).toBe(710);
    node.scrollTop = 2080;
    vis(true);
    Object.defineProperty(node, "scrollHeight", { value: 2600 });
    online = false;
    vis(false);
    await shown();
    expect(screen.getByRole("status")).toHaveTextContent("离线");
    expect(accountStorage().getItem("same-chat")).toBe("仅本机中文草稿 📝");
    expect(box.active()).toBe(true);
    expect(document.documentElement.dataset.ncPaused).toBe("1");
    expect(actions).toHaveLength(2);
    fireEvent.change(input, { target: { value: "离线继续编辑" } });
    fireEvent(window, new Event("nc-save-draft"));
    expect(accountStorage().getItem("same-chat")).toBe("离线继续编辑");
    expect(JSON.stringify(localStorage)).not.toContain("离线继续编辑");
    fireEvent.change(input, { target: { value: "仅本机中文草稿 📝" } });
    online = true;
    fireEvent(window, new Event("online"));
    fireEvent(window, new Event("online"));
    await waitFor(() =>
      expect(document.documentElement.dataset.ncPaused).toBeUndefined(),
    );
    await shown();
    expect(actions).toEqual(["session", "check", "check"]);
    expect(node.scrollTop).toBeGreaterThanOrEqual(2280);
    drop = true;
    vis(true);
    vis(false);
    await screen.findByText(/正在自动重试/);
    expect(box.active()).toBe(true);
    await waitFor(
      () => expect(document.documentElement.dataset.ncPaused).toBeUndefined(),
      { timeout: 2500 },
    );
    await shown();
    expect(actions.slice(3)).toEqual(["check", "check"]);
    // A denial on reconnect must unmount the tree and release its writer.
    vis(true);
    online = false;
    vis(false);
    await shown();
    deny = true;
    online = true;
    fireEvent(window, new Event("online"));
    expect(
      await screen.findByText("私人空间已锁定", {}, { timeout: 2500 }),
    ).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(box.active()).toBe(false);
    await act(async () => {
      await Promise.resolve();
    });
    expect(released).toBe(1);
  } finally {
    clock.mockRestore();
    view.unmount();
    restore.forEach((fn) => fn());
    document.body.inert = false;
    document.body.style.opacity = "";
    document.documentElement.style.visibility = "";
    localStorage.clear();
  }
}, 12000);
