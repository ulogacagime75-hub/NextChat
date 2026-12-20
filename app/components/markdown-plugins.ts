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

export const markdownPlugins: Pick<Options, "remarkPlugins" | "rehypePlugins"> =
  {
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
