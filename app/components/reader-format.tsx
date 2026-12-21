import ReactMarkdown from "react-markdown";
import { MarkdownTable } from "./markdown-table";
import { escapeBrackets, markdownPluginsFor } from "./markdown-plugins";
import { copyToClipboard } from "../utils";
import { sourceForPart, type ReaderPart } from "./reader-pages";

function formatMath(source: string) {
  const normalized = escapeBrackets(source);
  // remark-math treats a lone single-line $$...$$ as inline math unless
  // the opening and closing delimiters occupy their own lines.
  const display = /^\s*\$\$([^\r\n]+)\$\$\s*$/.exec(normalized);
  if (display && !display[1].includes("$$"))
    return "$$\n" + display[1] + "\n$$";
  return normalized;
}

export default function ReaderFormat({
  text,
  part,
  definitions,
}: {
  text: string;
  part: ReaderPart;
  definitions: Map<string, { start: number; end: number }>;
}) {
  const source = sourceForPart(text, part, definitions);
  const code = part.code;
  const markdown = code ? source : formatMath(source);
  // In a long transcript the preview is entirely passive. In particular
  // fenced HTML/Mermaid is code, and scrolling never requests external images.
  return (
    <ReactMarkdown
      {...markdownPluginsFor(markdown)}
      components={{
        table: MarkdownTable,
        img: ({ alt }) => <span>{alt || "图片"}</span>,
        a: ({ children, href, title }) => (
          <a
            href={href}
            title={title}
            target="_blank"
            rel="noopener noreferrer"
          >
            {children}
          </a>
        ),
        pre: ({ children }) => (
          <pre>
            <button
              type="button"
              aria-label="复制完整代码"
              className="copy-code-button"
              onClick={(event) => {
                if (document.body.inert || document.hidden) return;
                const value = code
                  ? text.slice(code.start, code.end)
                  : event.currentTarget.parentElement?.querySelector("code")
                      ?.textContent;
                if (value != null) void copyToClipboard(value);
              }}
            />
            {children}
          </pre>
        ),
      }}
    >
      {markdown}
    </ReactMarkdown>
  );
}
