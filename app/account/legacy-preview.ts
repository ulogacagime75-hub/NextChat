import { StoreKey } from "../constant";
import type { ChatSession } from "../store/chat";
import { chatForCloud } from "./scope";

// Compatibility reader only. No account assignment, store writes, or network.
// Do not forward source IDs, masks, provider configuration, or sync markers.
export function inspectLegacyBackup(raw: string) {
  const invalid = () => new Error("无法识别备份格式，原文件没有改动。");
  let app;
  try {
    app = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  const store = app?.[StoreKey.Chat];
  const chats = store?.sessions ?? store?.state?.sessions;
  if (!Array.isArray(chats)) throw invalid();
  return chats.map((session, index) => {
    if (
      !session ||
      !Array.isArray(session.messages) ||
      typeof session.topic !== "string"
    )
      throw invalid();
    for (const m of session.messages) {
      if (!m || typeof m.role !== "string") throw invalid();
      if (m.role !== "user" && m.role !== "assistant") continue;
      if (
        typeof m.content !== "string" &&
        (!Array.isArray(m.content) ||
          m.content.some((c: unknown) => {
            if (!c || typeof c !== "object" || !("type" in c)) return true;
            return (
              c.type === "text" &&
              (!("text" in c) || typeof c.text !== "string")
            );
          }))
      )
        throw invalid();
    }
    const clean = chatForCloud(session as ChatSession);
    const messages = clean.messages.map((m, i) => ({
      index: i,
      role: m.role,
      content: m.content,
      date: typeof m.date === "string" ? m.date : "",
    }));
    return {
      index,
      topic: clean.topic,
      messages,
      omitted: session.messages.length - messages.length,
      hasAttachments: session.messages.some(
        (m: { content: unknown }) =>
          Array.isArray(m.content) && m.content.some((c) => c.type !== "text"),
      ),
    };
  });
}
