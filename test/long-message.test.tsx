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

test("a queued intersection from a previous page cannot launch formatting", () => {
  const previous = Object.getOwnPropertyDescriptor(
    window,
    "IntersectionObserver",
  );
  const callbacks: Array<
    (entries: Partial<IntersectionObserverEntry>[]) => void
  > = [];
  const remove = jest.fn();
  const disconnect = jest.fn();
  Object.defineProperty(window, "IntersectionObserver", {
    configurable: true,
    value: class {
      constructor(callback: (typeof callbacks)[number]) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve = remove;
      disconnect = disconnect;
    },
  });
  try {
    const view = render(
      <LongMessage content={"## 段落标题\n\n".repeat(3000)} />,
    );
    const target = view.container.querySelector("[data-block-offset]")!;
    fireEvent.click(screen.getByText("下页"));
    expect(callbacks).toHaveLength(2);
    expect(disconnect).toHaveBeenCalledTimes(1);
    callbacks[0]([{ target, isIntersecting: true }]);
    expect(remove).not.toHaveBeenCalled();
    view.unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
  } finally {
    if (previous)
      Object.defineProperty(window, "IntersectionObserver", previous);
    else Reflect.deleteProperty(window, "IntersectionObserver");
  }
});
