/// <reference types="highlight.js/types/index.d.ts" />
import "katex/dist/katex.min.css";
import type { Options } from "react-markdown";
import RemarkMath from "remark-math";
import RemarkGfm from "remark-gfm";
import RemarkBreaks from "remark-breaks";
import RehypeKatex from "rehype-katex";
import RehypeHighlight from "rehype-highlight";
import matlab from "highlight.js/lib/languages/matlab";
import verilog from "highlight.js/lib/languages/verilog";

const markdownPlugins: Pick<Options, "remarkPlugins" | "rehypePlugins"> = {
  remarkPlugins: [RemarkMath, RemarkGfm, RemarkBreaks],
  rehypePlugins: [
    [RehypeKatex, { trust: false, strict: "ignore" }],
    [
      RehypeHighlight,
      {
        detect: false,
        ignoreMissing: true,
        languages: { matlab, verilog },
      },
    ],
  ],
};

// GFM's email matcher repeatedly scans long uninterrupted words for a
// missing @. Only omit the extension when none of its syntax can occur:
// URLs, email, tables, task lists, footnotes, strikethrough or entities.
// Keep the CommonMark, math, line break and highlighting pipeline intact.
const basePlugins: typeof markdownPlugins = {
  ...markdownPlugins,
  remarkPlugins: [RemarkMath, RemarkBreaks],
};
export function markdownPluginsFor(source: string) {
  return /[.@:|~\[&]/.test(source) ? markdownPlugins : basePlugins;
}

// Protect literal code while normalizing both TeX and Markdown delimiters.
export function escapeBrackets(text: string) {
  const pattern =
    /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)|\\\[([\s\S]*?[^\\])\\\]|\\\((.*?)\\\)/g;
  return text.replace(pattern, (match, code, block, inline) => {
    if (code) return code;
    if (block) return "$$" + block + "$$";
    if (inline) return "$" + inline + "$";
    return match;
  });
}
