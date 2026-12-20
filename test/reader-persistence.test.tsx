import { jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { unlock, lock } from "../app/account/vault";
import {
  textRevision,
  useReadingPage,
} from "../app/components/use-chat-position";
import { LongMessage } from "../app/components/long-message";

test("formatted page survives raw-mode reload even when page boundaries differ", () => {
  unlock({
    id: "00000000-0000-4000-8000-000000000009",
    email: "a@example.invalid",
    vault: "12".repeat(32),
  });
  const content = ("## 频谱分析\n\n" + "测试文字".repeat(180) + "\n\n").repeat(
    80,
  );
  function Reader() {
    const page = useReadingPage("local", "sample", textRevision(content));
    return <LongMessage content={content} {...page} />;
  }
  function mount() {
    const view = render(<Reader />);
    const reader = screen.getByRole("navigation").parentElement!;
    reader.scrollIntoView = jest.fn();
    return { ...view, reader };
  }
  const previous = Object.getOwnPropertyDescriptor(
    window,
    "IntersectionObserver",
  );
  // Keep the formatting chunk deferred for this navigation-only test.
  Object.defineProperty(window, "IntersectionObserver", {
    configurable: true,
    value: class {
      observe() {}
      disconnect() {}
    },
  });
  try {
    const formatted = mount();
    fireEvent.click(screen.getByText("下页"));
    const pageStart = formatted.reader.dataset.readerOffset;
    expect(formatted.reader.dataset.readerPage).toBe("1");
    fireEvent.click(screen.getByText("原文"));
    expect(formatted.reader.dataset.readerRaw).toBe("1");
    expect(formatted.reader.dataset.readerOffset).not.toBe(pageStart);
    formatted.unmount();
    const raw = mount();
    expect(raw.reader.dataset.readerRaw).toBe("1");
    fireEvent.click(screen.getByText("排版"));
    expect(raw.reader.dataset.readerPage).toBe("1");
    expect(raw.reader.dataset.readerOffset).toBe(pageStart);
    raw.unmount();
    const reopened = mount();
    expect(reopened.reader.dataset.readerPage).toBe("1");
    expect(reopened.reader.dataset.readerRaw).toBe("0");
    reopened.unmount();
  } finally {
    if (previous)
      Object.defineProperty(window, "IntersectionObserver", previous);
    else Reflect.deleteProperty(window, "IntersectionObserver");
    lock();
    localStorage.clear();
  }
});
