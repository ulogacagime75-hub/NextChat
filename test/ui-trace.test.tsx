import { jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  traceUI,
  observeUI,
  readTrace,
  clearTrace,
} from "../app/account/ui-trace";
import { TracePanel } from "../app/account/trace-panel";
beforeEach(() => clearTrace());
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
