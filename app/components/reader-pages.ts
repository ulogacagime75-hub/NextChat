// Pagination is a view index. All offsets refer to the original UTF-16 string,
// including its original newlines, never to transformed Markdown or HTML.
import { previewPages } from "../account/version-preview";

export const richTextLimit = 16384;
const pageSize = 4096;
const pageRows = 96;
type Range = { start: number; end: number };
export type ReaderPart = Range & {
  code?: Range & { language: string };
  tableHead?: Range;
  literal?: boolean;
};
export type ReaderPage = Range & { parts: ReaderPart[] };
const reference = /^ {0,3}\[([^\[\]\r\n]+)\]:[ \t]+\S/;
function headerRule(line: string) {
  return (
    line.includes("|") &&
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .every((cell) => /^:?-+:?$/.test(cell.trim()))
  );
}
const fence = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/;
const display = /^\s*(\$\$|\\\[)/;
const heading = /^ {0,3}#{1,6}\s/;
const labelKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function indexReader(text: string) {
  const pages: ReaderPage[] = [];
  const definitions = new Map<string, Range>();
  const eol = /\r\n?|\n/g;
  function lineEnd(start: number) {
    eol.lastIndex = start;
    return eol.test(text) ? eol.lastIndex : text.length;
  }
  let rows = 0;
  function add(part: ReaderPart, count: number) {
    let page = pages[pages.length - 1];
    const continuation = part.tableHead && part.start > part.tableHead.start;
    if (
      !page ||
      continuation ||
      part.end - page.start > pageSize ||
      rows + count > pageRows
    ) {
      page = { start: part.start, end: part.end, parts: [] };
      pages.push(page);
      rows = 0;
    }
    page.parts.push(part);
    page.end = part.end;
    rows += count;
  }

  // Very long fenced blocks remain copyable in full. Only their current
  // lines get highlighted. A table continuation reuses its header for layout.
  function addLines(part: ReaderPart) {
    let start = part.start;
    // Keep the first and last fence with actual code. Malformed giant fence
    // metadata should degrade locally, never create an unbounded code node.
    if (
      part.code &&
      (part.code.start - start > pageSize ||
        part.end - part.code.end > pageSize)
    )
      part = { start, end: part.end, literal: true };
    if (part.tableHead && part.tableHead.end - start > pageSize)
      part = { start, end: part.end, literal: true };
    const first = part.code?.start ?? part.tableHead?.end ?? start;
    const last = part.code?.end ?? part.end;
    let count = part.tableHead ? 2 : part.code ? 1 : 0;
    // Bound generated cells as well as input rows. GFM pads short rows to
    // header width, so an unusually wide table could otherwise explode.
    const columns = part.tableHead
      ? text.slice(start, first).split("|").length
      : 0;
    const rowBudget = columns
      ? Math.min(pageRows, Math.max(3, Math.floor(pageSize / columns)))
      : pageRows;
    for (let at = first; at < last; ) {
      const end = lineEnd(at);
      if (
        at > first &&
        at > start &&
        (end - start > pageSize || count >= rowBudget)
      ) {
        add({ ...part, start, end: at }, count);
        start = at;
        count = 0;
      }
      if (end - start + (end === last ? part.end - last : 0) > richTextLimit) {
        // A single giant row or expression falls back locally. A minified
        // program can still use bounded code slices and copy in full.
        const raw = previewPages([{ content: text.slice(at, end) }]);
        for (const [piece] of raw) {
          const to = at + piece.end === last ? part.end : at + piece.end;
          add({ ...part, start, end: to, literal: !part.code }, 1);
          start = to;
        }
        count = 0;
      } else count++;
      at = end;
    }
    if (start < part.end) add({ ...part, start }, count);
  }

  for (let start = 0; start < text.length; ) {
    let end = lineEnd(start);
    const first = text.slice(start, end);
    const opening = fence.exec(first);
    const math = display.exec(first);
    const def = reference.exec(first);
    const part: ReaderPart = { start, end };
    if (opening) {
      const token = opening[1];
      const language = opening[2].trim().split(/\s+/, 1)[0];
      const code = { start: end, end: text.length, language };
      part.code = code;
      while (end < text.length) {
        const at = end;
        end = lineEnd(at);
        const line = text.slice(at, end);
        const close = fence.exec(line);
        if (
          close &&
          close[1][0] === token[0] &&
          close[1].length >= token.length &&
          !close[2].trim()
        ) {
          code.end = at;
          break;
        }
      }
    } else if (math) {
      const close = math[1] === "$$" ? "$$" : "\\]";
      if (!first.slice(math[0].length).includes(close)) {
        // An unclosed expression may degrade only its own paragraph.
        let closed = false;
        while (end < text.length) {
          const next = lineEnd(end);
          const line = text.slice(end, next);
          if (!line.trim() || heading.test(line) || fence.test(line)) break;
          end = next;
          if (line.includes(close)) {
            closed = true;
            break;
          }
        }
        if (!closed) part.literal = true;
      }
      if (end - start <= richTextLimit) {
        add({ ...part, end }, 1);
        start = end;
        continue;
      }
      part.literal = true;
    } else if (def) {
      const key = labelKey(def[1]);
      if (!definitions.has(key)) definitions.set(key, { start, end });
    } else if (first.trim() && !heading.test(first)) {
      if (first.includes("|") && end < text.length) {
        const next = lineEnd(end);
        const rule = text.slice(end, next);
        if (headerRule(rule)) {
          end = next;
          part.tableHead = { start, end };
        }
      }
      while (end < text.length) {
        const next = lineEnd(end);
        const line = text.slice(end, next);
        if (
          !line.trim() ||
          fence.test(line) ||
          display.test(line) ||
          heading.test(line) ||
          reference.test(line)
        )
          break;
        if (part.tableHead && !line.includes("|")) break;
        // A GFM table may directly follow a paragraph.
        if (!part.tableHead && line.includes("|") && next < text.length) {
          const after = text.slice(next, lineEnd(next));
          if (headerRule(after)) break;
        }
        end = next;
      }
    } else if (!first.trim()) {
      // Blank lines are preserved by the index, without hundreds of empty
      // Markdown roots when the source contains extensive spacing.
      while (end < text.length && end - start < pageSize) {
        const next = lineEnd(end);
        if (next - start > pageSize || text.slice(end, next).trim()) break;
        end = next;
      }
      if (end - start <= pageSize) {
        add({ start, end }, 0);
        start = end;
        continue;
      }
    }
    part.end = end;
    addLines(part);
    start = end;
  }
  if (!pages.length) pages.push({ start: 0, end: 0, parts: [] });
  return { pages, definitions };
}

export function sourceForPart(
  text: string,
  part: ReaderPart,
  definitions: Map<string, Range>,
) {
  const source = text.slice(part.start, part.end);
  if (part.literal) return source;
  if (part.code) {
    const { start, end, language } = part.code;
    const code = text.slice(
      Math.max(start, part.start),
      Math.min(end, part.end),
    );
    // Use a fence longer than any backtick run in this slice.
    const runs = code.match(/`+/g);
    const marker = "`".repeat(
      (runs ?? []).reduce((max, run) => Math.max(max, run.length), 2) + 1,
    );
    const lang = /^[\w#+.-]+$/.test(language) ? language.toLowerCase() : "";
    return (
      marker + lang + "\n" + code + (code.endsWith("\n") ? "" : "\n") + marker
    );
  }
  const head = part.tableHead;
  let result =
    head && part.start > head.start
      ? text.slice(head.start, head.end) + source
      : source;
  if (definitions.size && !reference.test(source)) {
    const used = new Set<string>();
    for (const m of result.matchAll(/\[([^\[\]\r\n]+)\]/g)) {
      const key = labelKey(m[1]);
      const def = definitions.get(key);
      if (
        def &&
        !used.has(key) &&
        result.length + def.end - def.start + 2 <= richTextLimit
      ) {
        result += "\n\n" + text.slice(def.start, def.end);
        used.add(key);
      }
    }
  }
  return result;
}
