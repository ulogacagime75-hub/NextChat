import {
  indexReader,
  sourceForPart,
  richTextLimit,
} from "../app/components/reader-pages";

test.each([
  "a".repeat(4095) + "🌊\r\n" + "文".repeat(18000),
  "段落\n\n### 公式\n\n".repeat(1400),
  "\n".repeat(6000) + "正文\n" + "\r\n".repeat(40),
  "    缩进\n".repeat(75) + "x".repeat(20000) + "\n后文",
  "#\n".repeat(500) + "```c\n" + "x".repeat(33000) + "\n```\n",
  "## 课设\n\n" + "1. 标题\n2. 对比\n  * 结果\n".repeat(2100),
])("every original offset belongs to exactly one part %#", (source) => {
  const { pages } = indexReader(source);
  let cursor = 0;
  for (const page of pages) {
    expect(page.start).toBe(cursor);
    expect(page.end - page.start).toBeLessThanOrEqual(richTextLimit);
    for (const part of page.parts) {
      if (part.start !== cursor) throw new Error("page gap");
      cursor = part.end;
    }
    expect(page.end).toBe(cursor);
    expect(source.slice(page.start, page.end)).not.toMatch(/[\ud800-\udbff]$/);
    expect(source.slice(cursor - 1, cursor + 1)).not.toBe("\r\n");
  }
  expect(cursor).toBe(source.length);
});

test("cross-page formulas stay intact and long code segments retain the original block range", () => {
  const equation =
    "\\[\n\\begin{aligned}\nx(t)&=A\\cos(\\omega t)\\\\\nX(s)&=\\frac{As}{s^2+\\omega^2}\n\\end{aligned}\n\\]\n";
  const code = 'printf("$a$");\r\n'.repeat(600);
  const text = "x".repeat(4080) + "\n" + equation + "~~~~C\n" + code + "~~~~\n";
  const { pages, definitions } = indexReader(text);
  const parts = pages.flatMap((p) => p.parts);
  expect(text.slice(parts[1].start, parts[1].end)).toEqual(equation);
  const blocks = parts.filter((p) => p.code);
  expect(blocks.length).toBeGreaterThan(1);
  for (const p of blocks) {
    expect(text.slice(p.code!.start, p.code!.end)).toBe(code);
    expect(sourceForPart(text, p, definitions)).toMatch(/^```c\n[\s\S]*\n```$/);
  }
});

test("tables re-use their own header only for display. Cross-page links keep definitions", () => {
  const header = "| 列 A | 列 B |\n| :-- | --: |\n";
  const text =
    "# 数据\n" +
    header +
    "| 测试 | 2 |\n".repeat(340) +
    "\n[手册][ref]\n\n" +
    "x".repeat(4200) +
    "\n[ref]: https://example.invalid/read\n";
  const { pages, definitions } = indexReader(text);
  const blocks = pages
    .flatMap((page) => page.parts)
    .filter((part) => part.tableHead);
  expect(blocks.length).toBeGreaterThan(1);
  const rows = blocks.map((part) => sourceForPart(text, part, definitions));
  expect(rows.every((r) => r.startsWith(header))).toBe(true);
  expect(rows.join("").split("| 测试 |")).toHaveLength(341);
  const link = pages
    .flatMap((p) => p.parts)
    .find((p) => text.slice(p.start, p.end).startsWith("[手册]"));
  expect(sourceForPart(text, link!, definitions)).toContain(
    "[ref]: https://example.invalid/read",
  );
});

test("large minified code and exact-width final lines never orphan a fence or lose the full copy range", () => {
  for (const body of [
    "x".repeat(4090) + "\n",
    "let value='🚀';".repeat(4200) + "\r\n",
  ]) {
    const text = "~~~verilog\r\n" + body + "~~~";
    const { pages } = indexReader(text);
    const parts = pages.flatMap((page) => page.parts);
    const slices = parts.map((part) => {
      expect(part.literal).toBeFalsy();
      const code = part.code!;
      expect(text.slice(code.start, code.end)).toBe(body);
      const chunk = text.slice(
        Math.max(part.start, code.start),
        Math.min(part.end, code.end),
      );
      expect(chunk.length).toBeGreaterThan(0);
      expect(chunk).not.toMatch(/[\ud800-\udbff]$/);
      return chunk;
    });
    expect(slices.join("")).toBe(body);
  }
});

test("unclosed math stops at a paragraph and a giant row falls back without swallowing a later heading", () => {
  const text = "\\[\n\\bad\n\n" + "x".repeat(19000) + "\n\n## 可阅读";
  const parts = indexReader(text).pages.flatMap((page) => page.parts);
  expect(parts[0].literal).toBe(true);
  expect(parts.filter((part) => part.literal).length).toBeGreaterThan(3);
  expect(parts.at(-1)?.literal).toBeFalsy();
  expect(text.slice(parts.at(-1)!.start)).toBe("## 可阅读");
});
