import type { chatForCloud } from "./scope";
import {
  validId,
  validTag,
  validPayload,
  blockBytes,
  maxBytes,
  batch,
  type Kind,
  type Piece,
} from "./protocol";
export type TextChat = ReturnType<typeof chatForCloud>;
export class SyncError extends Error {
  constructor(readonly status: number) {
    super("Cloud unavailable");
  }
}
export function requireValid(value: unknown): asserts value {
  if (!value) throw new SyncError(422);
}

const encoder = new TextEncoder();
export async function digest(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export function canonical(chat: TextChat) {
  requireValid(
    validId(chat.id) &&
      typeof chat.topic === "string" &&
      Array.isArray(chat.messages) &&
      chat.messages.length,
  );
  const ids = new Set<string>();
  const messages = chat.messages.map(({ id, role, date, content }) => {
    requireValid(
      validId(id) &&
        !ids.has(id) &&
        (role === "user" || role === "assistant") &&
        typeof content === "string" &&
        content.length &&
        typeof date === "string",
    );
    ids.add(id);
    return { id, role, date, content };
  });
  return JSON.stringify({ id: chat.id, topic: chat.topic, messages });
}
export function label(id: string, rev: number, kind: Kind) {
  return ["manifest-v2", id, rev, kind].join(":");
}

// The vault key never leaves the current account. A keyed fingerprint hides
// dictionary guesses and permits reuse only inside this owner's conversation.
export async function tagFor(
  key: Uint8Array,
  owner: string,
  id: string,
  text: string,
) {
  const h = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = await crypto.subtle.sign(
    "HMAC",
    h,
    encoder.encode("nc-chunk-v2:" + owner + ":" + id + ":" + text),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
type Reader = {
  tag: (id: string, text: string) => Promise<string>;
  decrypt: (label: string, payload: string) => string;
};
export const chunkLabel = (id: string, tag: string) =>
  "chunk-v2:" + id + ":" + tag;
export function groups<T>(values: T[]) {
  const result: T[][] = [];
  for (let i = 0; i < values.length; i += batch)
    result.push(values.slice(i, i + batch));
  return result;
}
export async function splitChat(
  box: Pick<Reader, "tag">,
  id: string,
  raw: string,
) {
  const bytes = encoder.encode(raw);
  requireValid(bytes.length > 0 && bytes.length <= maxBytes);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const unique = new Map<string, string>(),
    tags: string[] = [];
  for (let pos = 0; pos < bytes.length; ) {
    let end = Math.min(pos + blockBytes, bytes.length);
    while (end < bytes.length && (bytes[end] & 192) === 128) end--;
    const text = decoder.decode(bytes.subarray(pos, end));
    const tag = await box.tag(id, text);
    tags.push(tag);
    unique.set(tag, text);
    pos = end;
  }
  return { unique, tags };
}
export function parseManifest(raw: string) {
  const m = JSON.parse(raw);
  requireValid(
    m?.v === 2 &&
      Number.isInteger(m.bytes) &&
      m.bytes > 0 &&
      m.bytes <= maxBytes &&
      validTag(m.hash) &&
      Array.isArray(m.tags) &&
      m.tags.length > 0 &&
      m.tags.length <= 33 &&
      m.tags.every(validTag) &&
      JSON.stringify({ v: 2, bytes: m.bytes, hash: m.hash, tags: m.tags }) ===
        raw,
  );
  return m as { v: 2; bytes: number; hash: string; tags: string[] };
}
export async function openPart(box: Reader, id: string, p: Piece) {
  try {
    requireValid(validTag(p.tag) && validPayload(p.payload, true));
    const text = box.decrypt(chunkLabel(id, p.tag), p.payload);
    requireValid(
      text.length &&
        encoder.encode(text).length <= blockBytes &&
        (await box.tag(id, text)) === p.tag,
    );
    return text;
  } catch {
    throw new SyncError(422);
  }
}
export async function reassemble(
  id: string,
  m: ReturnType<typeof parseManifest>,
  parts: Map<string, string>,
) {
  try {
    const raw = m.tags
      .map((t) => {
        requireValid(parts.has(t));
        return parts.get(t);
      })
      .join("");
    requireValid(
      encoder.encode(raw).length === m.bytes && (await digest(raw)) === m.hash,
    );
    const chat = JSON.parse(raw) as TextChat;
    requireValid(chat.id === id && canonical(chat) === raw);
    return chat;
  } catch {
    throw new SyncError(422);
  }
}
