import { jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LongMessage } from "../app/components/long-message";
import { readTrace } from "../app/account/ui-trace";

let attempts = 0;
jest.unstable_mockModule("@/app/components/reader-format", async () => {
  attempts++;
  if (attempts === 1) throw new Error("fixture chunk unavailable");
  return {
    default: () => <h1>恢复排版</h1>,
  };
});

test("offline source is usable and a failed formatter retries on reconnect", async () => {
  const v = render(
    <LongMessage content={"# 本地内容\n\n" + "示例\n".repeat(5999)} />,
  );
  await waitFor(() => expect(readTrace()).toContain("fallback"));
  expect(readTrace()).not.toMatch(/fixture|本地内容/);
  expect(v.container.textContent).toContain("# 本地内容");
  expect(attempts).toBe(1);
  fireEvent(window, new Event("online"));
  await waitFor(() =>
    expect(screen.getAllByRole("heading").length).toBeGreaterThan(0),
  );
  expect(attempts).toBe(2);
  v.unmount();
  fireEvent(window, new Event("online"));
  expect(attempts).toBe(2);
  expect(v.container.textContent).toBe("");
});
