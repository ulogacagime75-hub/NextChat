import { render } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import { markdownPluginsFor } from "../app/components/markdown-plugins";

test("a long word without GFM markers keeps CommonMark, math and line breaks", () => {
  const word = "X".repeat(16384);
  const source = "**标题**\n" + word + "\n$x+y$";
  const plugins = markdownPluginsFor(source);
  expect(plugins.remarkPlugins).toHaveLength(2);
  const { container } = render(
    <ReactMarkdown {...plugins}>{source}</ReactMarkdown>,
  );
  expect(container.querySelector("strong")).toHaveTextContent("标题");
  expect(container.querySelectorAll("br")).toHaveLength(2);
  expect(container.querySelector(".katex")).toBeTruthy();
  expect(container.textContent).toContain(word);
});

test.each([
  ["a@example.invalid", 'a[href="mailto:a@example.invalid"]'],
  ["www.example.invalid", 'a[href="http://www.example.invalid"]'],
  ["https://example.invalid", 'a[href="https://example.invalid"]'],
  ["|一|二|\n|-|-|\n|甲|乙|", "table td"],
  ["- [x] 完成", 'input[type="checkbox"]:checked'],
  ["~~修改~~", "del"],
  ["内容[^1]\n\n[^1]: 注释", "sup a"],
  ["a&#64;example&#46;invalid", 'a[href="mailto:a@example.invalid"]'],
])("keep extended Markdown for %s", (source, selector) => {
  const plugins = markdownPluginsFor(source);
  expect(plugins.remarkPlugins).toHaveLength(3);
  const { container } = render(
    <ReactMarkdown {...plugins}>{source}</ReactMarkdown>,
  );
  expect(container.querySelector(selector)).toBeTruthy();
});
