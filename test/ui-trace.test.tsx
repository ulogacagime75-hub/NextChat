import { jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  traceUI,
  observeUI,
  readTrace,
  clearTrace,
} from "../app/account/ui-trace";
import { TracePanel, RouteMonitor } from "../app/account/trace-panel";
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
