import { jest } from "@jest/globals";
import { render, screen, fireEvent } from "@testing-library/react";
import { LongMessage } from "../app/components/long-message";

test("the chat reader bounds each render, keeps every UTF-16 unit and does not run markup", () => {
  const content =
    "x".repeat(4095) + "🌊\r\n" + "<img src=x>段落内容 abc\n".repeat(8000);
  const view = render(<LongMessage content={content} initialRaw />);
  const nav = screen.getByRole("navigation", { name: "长消息翻页" });
  const root = nav.parentElement!;
  root.scrollIntoView = jest.fn();
  const next = screen.getByText("下页") as HTMLButtonElement;
  const text = () => nav.nextElementSibling!.textContent!;
  let result = "";
  document.body.inert = true;
  try {
    fireEvent.click(next);
    expect(text()).toBe("x".repeat(4095));
  } finally {
    document.body.inert = false;
  }
  for (let i = 0; i < 100; i++) {
    expect(text().length).toBeLessThanOrEqual(4096);
    expect(root.querySelector("img")).toBeNull();
    result += text();
    if (next.disabled) break;
    fireEvent.click(next);
  }
  expect(result).toBe(content);
  fireEvent.click(screen.getByText("首页"));
  expect(text()).toBe("x".repeat(4095));
  fireEvent.click(screen.getByText("末页"));
  expect(content.endsWith(text())).toBe(true);
  view.rerender(<LongMessage content={"短".repeat(4200)} />);
  expect(text()).toBe("短".repeat(104));
});
