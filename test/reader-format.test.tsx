import { jest } from "@jest/globals";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { LongMessage } from "../app/components/long-message";
import { indexReader } from "../app/components/reader-pages";

const copy = jest.fn();
jest.unstable_mockModule("@/app/utils", () => ({ copyToClipboard: copy }));
const electronic = String.raw`# 频域与时域

1. 傅里叶变换
2. 拉普拉斯变换

\[
\begin{aligned}
X(\omega)&=\int_{-\infty}^{\infty}x(t)e^{-j\omega t}\,dt\\
F(s)&=\int_0^\infty f(t)e^{-st}\,dt
\end{aligned}
\]

复数 \(z=a+jb\)，矩阵 \(A=\begin{bmatrix}1&2\\3&4\end{bmatrix}\)。

| 电阻 | 单位 |
| --- | --- |
| 50 | 欧姆 |

达西定律 $Q=\frac{k A \Delta p}{\mu L}$

`;
const programs = [
  ["MATLAB", "function y = demo(x)\ny = fft(x);\nend"],
  ["C", "int main(void) { return 0; }"],
  ["Python", "def main():\n    return 3j"],
  ["Verilog", "module example(input a, output y);\nassign y = a;\nendmodule"],
];

test("on-demand academic Markdown uses KaTeX, lists, table and actual highlighters", async () => {
  const input =
    electronic +
    programs
      .map(([lang, src]) => "```" + lang + "\n" + src + "\n```\n")
      .join("\n") +
    "\n<script>ignore</script>\n\n![图](https://example.invalid/not-loaded)\n\n" +
    "后续\n".repeat(7000) +
    "\n## 最后一页";
  const view = render(<LongMessage content={input} />);
  expect(
    await screen.findByRole(
      "heading",
      { name: "频域与时域" },
      { timeout: 6000 },
    ),
  ).toBeVisible();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("table")).toHaveTextContent("欧姆");
  expect(view.container.querySelectorAll(".katex")).toHaveLength(4);
  expect(view.container.querySelectorAll(".katex-error")).toHaveLength(0);
  for (const [lang] of programs) {
    const code = view.container.querySelector(
      "code.language-" + lang.toLowerCase(),
    );
    expect(
      code?.querySelector(".hljs-keyword,.hljs-built_in,.hljs-type"),
    ).toBeTruthy();
  }
  expect(view.container.querySelector("script,img,iframe")).toBeNull();
  expect(screen.queryByText("最后一页")).toBeNull();
  fireEvent.click(screen.getByText("末页"));
  expect(
    await screen.findByRole("heading", { name: "最后一页" }),
  ).toBeVisible();
});

test("later code slices copy the entire unaltered block and raw/format toggling reports source offsets", async () => {
  const block = "print('x')\r\n".repeat(2000);
  const source = "```python\r\n" + block + "```";
  const { pages } = indexReader(source);
  const onPageChange = jest.fn();
  const onDoubleClickCapture = jest.fn();
  const view = render(
    <LongMessage
      content={source}
      initialPage={1}
      initialOffset={pages[3].start + 2}
      onPageChange={onPageChange}
      onDoubleClickCapture={onDoubleClickCapture}
    />,
  );
  const btn = await screen.findByRole(
    "button",
    { name: "复制完整代码" },
    { timeout: 6000 },
  );
  fireEvent.click(btn);
  expect(copy).toHaveBeenCalledWith(block);
  expect(view.container.firstElementChild).toHaveAttribute(
    "data-reader-page",
    "3",
  );
  fireEvent.doubleClick(view.container.querySelector("code")!);
  expect(onDoubleClickCapture).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("下页"));
  expect(onPageChange).toHaveBeenCalledWith(4, pages[4].start, false);
  fireEvent.click(screen.getByText("原文"));
  expect(view.container.firstElementChild).toHaveAttribute(
    "data-reader-raw",
    "1",
  );
  expect(view.container.querySelector("code")).toBeNull();
  expect(onPageChange.mock.lastCall![2]).toBe(true);
  fireEvent.click(screen.getByText("排版"));
  await screen.findByRole("button", { name: "复制完整代码" });
  expect(view.container.firstElementChild).toHaveAttribute(
    "data-reader-raw",
    "0",
  );
  expect(view.container.firstElementChild).toHaveAttribute(
    "data-reader-page",
    "4",
  );
});

test("a broken equation leaves the rest of the message readable", async () => {
  const text =
    "$$\n\\frac{1}{\n$$\n\n## 正常内容\n\n**继续阅读**\n\n" + "x".repeat(20000);
  const view = render(<LongMessage content={text} />);
  expect(
    await screen.findByRole("heading", { name: "正常内容" }, { timeout: 6000 }),
  ).toBeVisible();
  expect(view.container.querySelector(".katex-error")).toBeTruthy();
  expect(view.container.querySelector("strong")).toHaveTextContent("继续阅读");
});

test("an off-screen message initially has a passive source placeholder", async () => {
  const prior = Object.getOwnPropertyDescriptor(global, "IntersectionObserver");
  const seen: Array<(entries: Partial<IntersectionObserverEntry>[]) => void> =
    [];
  Object.defineProperty(global, "IntersectionObserver", {
    configurable: true,
    value: class {
      constructor(fn: (typeof seen)[number]) {
        seen.push(fn);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  try {
    const v = render(
      <LongMessage content={"# 标题\n\n" + "其他段落\n".repeat(3000)} />,
    );
    expect(v.container.querySelector("h1")).toBeNull();
    expect(v.container.textContent).toContain("# 标题");
    act(() =>
      seen[0]([
        {
          isIntersecting: true,
          target: v.container.querySelector("[data-block-offset]")!,
        },
      ]),
    );
    await waitFor(() =>
      expect(v.container.querySelector("h1")).toHaveTextContent("标题"),
    );
    v.unmount();
  } finally {
    if (prior) Object.defineProperty(global, "IntersectionObserver", prior);
    else Reflect.deleteProperty(global, "IntersectionObserver");
  }
});

test("unsafe media, links and untrusted TeX commands remain passive while unknown code stays visible", async () => {
  const text = [
    "[点击](javascript:alert(1))",
    String.raw`$\includegraphics{https://example.invalid/bad.svg}$`,
    "~~~unlisted\n<script>alert(1)</script>\n~~~",
    "<iframe src='https://example.invalid/'></iframe>",
    "**仍可阅读**",
    "o".repeat(20000),
  ].join("\n\n");
  const view = render(<LongMessage content={text} />);
  await waitFor(() =>
    expect(view.container.querySelector("strong")).toHaveTextContent(
      "仍可阅读",
    ),
  );
  expect(
    view.container.querySelector("script,img,iframe,object,embed,video,audio"),
  ).toBeNull();
  expect(
    view.container.querySelector("a")?.getAttribute("href") ?? "",
  ).not.toContain("alert");
  expect(view.container.querySelector("code")).toHaveTextContent(
    "<script>alert(1)</script>",
  );
});

test("a throwing plugin downgrades only the failed block and traces no exception content", async () => {
  const { MarkdownBoundary } = await import(
    "../app/components/markdown-boundary"
  );
  const { readTrace } = await import("../app/account/ui-trace");
  function Broken(): never {
    throw new Error("private error payload");
  }
  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const v = render(
      <>
        <MarkdownBoundary fallback={<div>原文片段</div>}>
          <Broken />
        </MarkdownBoundary>
        <MarkdownBoundary fallback={<div>未降级</div>}>
          <h2>正常标题</h2>
        </MarkdownBoundary>
      </>,
    );
    expect(v.container).toHaveTextContent("原文片段");
    expect(screen.getByRole("heading")).toHaveTextContent("正常标题");
    expect(v.container).not.toHaveTextContent("private error payload");
    expect(readTrace()).toContain("fallback");
    expect(readTrace()).not.toMatch(/private error payload|原文片段|正常标题/);
  } finally {
    errors.mockRestore();
  }
});

test("single-line display formulas stay in display mode, including the bracket notation", async () => {
  const view = render(
    <LongMessage
      content={
        String.raw`\[\int_0^1 x\,dx=\frac12\]

$$H(s)=\frac{1}{1+sRC}$$

行内 $Z=R+jX$
` +
        "\n" +
        "x".repeat(20000)
      }
    />,
  );
  await waitFor(() =>
    expect(view.container.querySelectorAll(".katex-display")).toHaveLength(2),
  );
  expect(view.container.querySelectorAll(".math-inline .katex")).toHaveLength(
    1,
  );
});
