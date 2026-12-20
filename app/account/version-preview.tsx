"use client";

import { useMemo, useState } from "react";
import type { TextChat } from "./cloud";

// Only page the view. Keep the authenticated original intact for restore.
// Limit both layout work for a single huge string and the number of DOM nodes.
const pageSize = 4096;
const maxRows = 32;
type Slice = { index: number; start: number; end: number };

export function previewPages(messages: readonly { content: string }[]) {
  const pages: Slice[][] = [];
  let remaining = 0;
  for (let index = 0; index < messages.length; index++) {
    const text = messages[index].content;
    for (let start = 0; start < text.length; ) {
      if (remaining < 2 || pages[pages.length - 1].length >= maxRows) {
        pages.push([]);
        remaining = pageSize;
      }
      let end = Math.min(start + remaining, text.length);
      // Keep UTF-16 surrogate pairs and CRLF on the same page.
      if (end < text.length) {
        const before = text.charCodeAt(end - 1);
        const after = text.charCodeAt(end);
        if (
          (before >= 0xd800 &&
            before <= 0xdbff &&
            after >= 0xdc00 &&
            after <= 0xdfff) ||
          (before === 13 && after === 10)
        )
          end--;
      }
      pages[pages.length - 1].push({ index, start, end });
      remaining -= end - start;
      start = end;
    }
  }
  return pages;
}

export function VersionPreview({ chat }: { chat: TextChat }) {
  const pages = useMemo(() => previewPages(chat.messages), [chat]);
  const [page, setPage] = useState(0);
  const last = pages.length - 1;
  const current = Math.min(page, last);
  return (
    <>
      <strong>
        {chat.topic} · {chat.messages.length} 条
      </strong>
      {last > 0 && (
        <nav aria-label="备份预览翻页">
          <p aria-live="polite">
            第 {current + 1} / {pages.length} 页 · 恢复时包含全部原文
          </p>
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage(0)}
          >
            首页
          </button>
          <button
            type="button"
            disabled={current === 0}
            onClick={() => setPage(current - 1)}
          >
            上一页
          </button>
          <button
            type="button"
            disabled={current === last}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
          <button
            type="button"
            disabled={current === last}
            onClick={() => setPage(last)}
          >
            末页
          </button>
        </nav>
      )}
      <section key={current} aria-label="版本正文">
        {pages[current]?.map(({ index, start, end }) => {
          const m = chat.messages[index];
          return (
            <p key={m.id}>
              <b>
                {m.role === "user" ? "我" : "助手"} · {m.date}
                {start > 0 ? "（续）" : ""}
              </b>
              <br />
              {m.content.slice(start, end)}
            </p>
          );
        })}
      </section>
    </>
  );
}
