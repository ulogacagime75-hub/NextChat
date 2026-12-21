import { tryWrapHtmlCode } from "../app/components/markdown-html";

const html = "<!DOCTYPE html><body>abc</body>  \r\n</html>";
const wrapped = "\n```html\n" + html + "\n```\n";
test("ordinary uninterrupted lines are preserved at the full Markdown limit", () => {
  for (const character of ["x", "\n", "界"]) {
    const line = character.repeat(16384);
    expect(tryWrapHtmlCode(line)).toBe(line);
    expect(tryWrapHtmlCode(line + "!\n" + html)).toBe(line + "!" + wrapped);
  }
});

test("preserve embedded HTML fence handling and adjacent line boundaries", () => {
  expect(tryWrapHtmlCode("示例\r\n" + html + "\n\n")).toBe("示例" + wrapped);
  expect(tryWrapHtmlCode(html + " " + html)).toBe(wrapped + " " + wrapped);
  for (const tick of ["`", "``", "```"]) {
    const source = tick + "html\n" + html + "\n" + tick;
    expect(tryWrapHtmlCode(source)).toBe(source);
  }
  expect(tryWrapHtmlCode("普通 HTML\n" + html)).toBe("普通 " + wrapped);
});
