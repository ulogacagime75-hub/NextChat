import type { ChatSession } from "../store/chat";
import { privateRecords } from "./vault";

// Explicitly project text. No config stores, masks, system prompts, image URLs,
// API credentials, tool arguments, failed messages or partial streams.
export function chatForCloud(session: ChatSession) {
  return {
    id: session.id,
    topic: session.topic,
    messages: session.messages.flatMap((m) => {
      if (
        m.streaming ||
        m.isError ||
        m.isMcpResponse ||
        !["assistant", "user"].includes(m.role)
      )
        return [];
      const content =
        typeof m.content === "string"
          ? m.content
          : m.content
              .filter((c) => c.type === "text")
              .map((c) => c.text)
              .join("\n");
      if (!content) return [];
      return [{ id: m.id, role: m.role, date: m.date, content }];
    }),
  };
}

// Reserve only opaque session IDs. Phase 1 never sends queue data.
export async function savePendingIds(ids: string[]) {
  if (!ids.every((id) => typeof id === "string" && /^[\w-]{1,128}$/.test(id)))
    throw Error("Invalid ID");
  await privateRecords()?.write("queue:v1", JSON.stringify([...new Set(ids)]));
}
export async function pendingIds(): Promise<string[]> {
  return JSON.parse((await privateRecords()?.read("queue:v1")) ?? "[]");
}
