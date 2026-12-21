import { jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  traceUI,
  observeUI,
  readTrace,
  clearTrace,
} from "../app/account/ui-trace";
import { TracePanel, RouteMonitor } from "../app/account/trace-panel";
import { recoveryPrompt } from "../app/account/foreground-recovery";
beforeEach(() => clearTrace());
test.each(["chat", "list"] as const)(
  "recover a missing %s surface without navigation or automatic reload",
  (page) => {
    jest.useFakeTimers();
    const view = document.createElement("div");
    view.setAttribute(
      page === "chat" ? "data-nc-reader" : "data-nc-sidebar",
      "",
    );
    view.style.visibility = "visible";
    view.getBoundingClientRect = () =>
      ({
        width: 100,
        height: 100,
        top: 0,
        left: 0,
        bottom: 100,
        right: 100,
      }) as DOMRect;
    document.body.append(view);
    const host = render(
      <div inert>
        <RouteMonitor page={page} />
      </div>,
    );
    try {
      act(() => jest.advanceTimersByTime(4200));
      expect(screen.queryByRole("status")).toBeNull();
      view.style.opacity = "0";
      window.dispatchEvent(new Event("nc-view-restored"));
      act(() => jest.advanceTimersByTime(3000));
      expect(screen.queryByRole("status")).toBeNull();
      act(() => jest.advanceTimersByTime(1200));
      expect(
        screen.getByRole("button", { name: "重新加载页面" }).closest("[inert]"),
      ).toBeNull();
      expect(readTrace()).toContain("missing");
      view.style.opacity = "1";
      act(() => jest.advanceTimersByTime(1600));
      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      host.unmount();
      view.remove();
      jest.useRealTimers();
    }
  },
);
test("only bounded event labels and coarse timing survive, never the target, stack or URL", () => {
  const stop = observeUI();
  const root = document.createElement("div");
  root.dataset.rfdDraggableId = "private-id";
  root.textContent = "test-private";
  document.body.appendChild(root);
  window.dispatchEvent(
    new ErrorEvent("error", {
      message: "test-private",
      filename: "file-private",
    }),
  );
  fireEvent.click(root);
  traceUI("private-id" as "click");
  expect(readTrace()).toContain("runtime");
  expect(readTrace()).toContain("click");
  expect(readTrace()).not.toMatch(/private/);
  for (let i = 0; i < 110; i++) traceUI("list");
  expect(readTrace().split("\n")).toHaveLength(60);
  expect(sessionStorage.getItem("nc:ui-trace:v1")).not.toMatch(/private/);
  stop();
  root.remove();
  render(<TracePanel />);
  fireEvent.click(screen.getByText("清空记录"));
  expect(readTrace()).toBe("");
});
test("no diagnostic storage permission cannot block reading", () => {
  const set = jest
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("denied");
    });
  try {
    expect(() => traceUI("chat")).not.toThrow();
    expect(readTrace()).toContain("chat");
  } finally {
    set.mockRestore();
  }
});

test.each(["transparent", "disabled", "removed"])(
  "a previously usable reader can become %s without a resize",
  async (state) => {
    jest.useFakeTimers();
    const host = render(
      <>
        <div data-testid="pane">
          <div
            data-nc-reader=""
            data-testid="reader"
            style={{ visibility: "visible" }}
          />
        </div>
        <RouteMonitor page="chat" />
      </>,
    );
    try {
      const pane = screen.getByTestId("pane");
      const reader = screen.getByTestId("reader");
      reader.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 200,
          height: 150,
          right: 200,
          bottom: 150,
        }) as DOMRect;
      const tick = async (ms: number) =>
        act(async () => {
          await jest.advanceTimersByTimeAsync(ms);
        });
      await tick(250);
      expect(readTrace()).toContain("reader");
      if (state === "transparent") pane.style.opacity = "0";
      if (state === "disabled") pane.setAttribute("inert", "");
      if (state === "removed") reader.remove();
      await tick(3900);
      expect(
        screen.getByRole("link", { name: "返回会话列表" }).closest("[inert]"),
      ).toBeNull();
      pane.removeAttribute("inert");
      pane.style.opacity = "1";
      if (state === "removed") pane.append(reader);
      await tick(1600);
      expect(screen.queryByRole("status")).toBeNull();
    } finally {
      host.unmount();
      jest.useRealTimers();
    }
  },
);

test("on a delayed frame, let the controller cancel a redundant modal before focus moves", () => {
  jest.useFakeTimers();
  const recover = jest.fn();
  const recheck = jest.fn(() => prompt.stop());
  const prompt = recoveryPrompt(recover, recheck);
  try {
    prompt.wait();
    jest.advanceTimersByTime(3600);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(recover).not.toHaveBeenCalled();
    expect(document.querySelector("dialog")).toBeNull();
    expect(readTrace()).not.toContain("prompt");
  } finally {
    prompt.stop();
    jest.useRealTimers();
  }
});

test("back action and sampled reader events reveal no content, identifiers or coordinates", () => {
  const stop = observeUI();
  const host = render(
    <>
      <button data-nc-back="">
        <span>private</span>
      </button>
      <div data-nc-reader="private" data-testid="reader" />
    </>,
  );
  try {
    const back = screen.getByText("private");
    const reader = screen.getByTestId("reader");
    fireEvent.touchStart(back);
    fireEvent.touchEnd(back);
    fireEvent.click(back);
    fireEvent.touchStart(reader);
    for (let i = 0; i < 25; i++) fireEvent.scroll(reader);
    expect(readTrace()).toMatch(
      /back-touch[^]*back-release[^]*back-click[^]*reader-touch/,
    );
    expect(readTrace().match(/reader-scroll/g)).toHaveLength(1);
    expect(sessionStorage.getItem("nc:ui-trace:v1")).not.toContain("private");
  } finally {
    stop();
    host.unmount();
  }
});

test("discard, navigation, first paint, task and input diagnostics store only fixed labels", () => {
  const old = [
    [performance, "getEntriesByType"],
    [document, "wasDiscarded"],
    [window, "PerformanceObserver"],
  ] as const;
  const undo = old.map(([target, key]) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    return () => {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    };
  });
  const disconnect = jest.fn();
  class Observer {
    static supportedEntryTypes = ["paint", "longtask", "event"];
    constructor(
      private callback: (list: { getEntries: () => unknown[] }) => void,
    ) {}
    observe({ type }: { type: string }) {
      const name =
        type === "paint"
          ? "first-contentful-paint"
          : type === "event"
          ? "click"
          : "private";
      this.callback({
        getEntries: () => [
          { name, startTime: 4071, duration: 1082, target: "private" },
        ],
      });
    }
    disconnect = disconnect;
  }
  try {
    Object.assign(performance, {
      getEntriesByType: () => [{ type: "reload", name: "private" }],
    });
    Object.assign(document, { wasDiscarded: true });
    Object.assign(window, { PerformanceObserver: Observer });
    const stop = observeUI();
    stop();
    expect(disconnect).toHaveBeenCalledTimes(3);
    expect(
      readTrace()
        .split("\n")
        .map((line) => line.split(" ")[0]),
    ).toEqual(["discarded", "nav-reload", "late-paint", "stall", "input-lag"]);
    expect(sessionStorage.getItem("nc:ui-trace:v1")).not.toMatch(
      /private|4071|1082/,
    );
  } finally {
    undo.forEach((fn) => fn());
  }
});

test.each([
  [
    JSON.stringify({
      commitHash: "bead123" + "e".repeat(33),
      extra: "do-not-print",
    }),
    "bead123",
  ],
  ['{"commitHash":"do-not-print"}', "未知"],
  ["not-json", "未知"],
])(
  "display only a validated public build prefix on request",
  async (content, expected) => {
    const meta = document.createElement("meta");
    meta.name = "config";
    meta.content = content;
    document.head.append(meta);
    const view = render(<TracePanel />);
    try {
      expect(screen.queryByText(/本页构建/)).toBeNull();
      fireEvent.click(screen.getByText("本页故障诊断"));
      await screen.findByText("本页构建 " + expected);
      expect(view.container.textContent).not.toMatch(/do-not-print|not-json/);
      expect(readTrace()).not.toMatch(/bead123|do-not-print/);
    } finally {
      view.unmount();
      meta.remove();
    }
  },
);
