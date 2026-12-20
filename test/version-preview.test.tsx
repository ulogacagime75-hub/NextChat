import { fireEvent, render, screen } from "@testing-library/react";
import { previewPages, VersionPreview } from "../app/account/version-preview";
import type { TextChat } from "../app/account/cloud";

function fixture(content: string, id = "one"): TextChat["messages"][number] {
  return { id, role: "user", date: "today", content };
}
test("realistic long preview bounds its DOM and displays both ends without changing restore data", () => {
  const raw =
    Array.from(
      { length: 8000 },
      (_, i) =>
        `模拟井组 L8 第${String(i + 1).padStart(
          4,
          "0",
        )}段 模型假设 保留中文表情🌊 层号${i % 41} 流量${i % 37} `,
    ).join("") + "末尾完整标记L8。";
  const chat = { id: "t", topic: "测试", messages: [fixture(raw)] };
  render(<VersionPreview chat={chat} />);
  const body = () => screen.getByLabelText("版本正文").textContent!;
  expect(body()).toContain("第0001段");
  expect(body().length).toBeLessThan(4200);
  expect(body()).not.toContain("末尾完整标记");
  fireEvent.click(screen.getByText("下一页"));
  expect(body()).toContain("（续）");
  fireEvent.click(screen.getByText("上一页"));
  expect(body()).toContain("第0001段");
  fireEvent.click(screen.getByText("末页"));
  expect(body()).toContain("第8000段");
  expect(body().endsWith("末尾完整标记L8。")).toBe(true);
  fireEvent.click(screen.getByText("首页"));
  expect(body()).toContain("第0001段");
  expect(chat.messages[0].content).toBe(raw);
});
test("page boundaries preserve pairs, CRLF, ordering and every character up to the chat limit", () => {
  const messages = [
    fixture(
      "a".repeat(4095) +
        "🌊".repeat(2) +
        "好".repeat(4091) +
        "\r\n" +
        "b".repeat(8 * 1024 * 1024 - 24000),
    ),
    ...Array.from({ length: 500 }, (_, i) => fixture(String(i), String(i))),
  ];
  const pages = previewPages(messages);
  const pieces: string[][] = messages.map(() => []);
  let bounded = true;
  for (const page of pages) {
    if (
      page.length > 32 ||
      page.reduce((n, x) => n + x.end - x.start, 0) > 4096
    )
      bounded = false;
    for (const { index, start, end } of page) {
      const part = messages[index].content.slice(start, end);
      if (
        !part ||
        /[\ud800-\udbff\r]$/.test(part) ||
        /^[\udc00-\udfff\n]/.test(part)
      )
        bounded = false;
      pieces[index].push(part);
    }
  }
  expect(bounded).toBe(true);
  expect(pieces.every((p, i) => p.join("") === messages[i].content)).toBe(true);
  expect(
    pages
      .flat()
      .map((x) => x.index)
      .every((n, i, a) => i === 0 || a[i - 1] <= n),
  ).toBe(true);
});
