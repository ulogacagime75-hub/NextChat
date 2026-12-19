import type { ChatSession } from "../store/chat";
import { chatForCloud } from "./scope";
import {
  validId,
  validRev,
  validKind,
  validPayload,
  maxPayload,
  type Version,
  type Kind,
  type Operation,
} from "./protocol";
import type { cloudVault } from "./vault";

export type CryptoBox = NonNullable<ReturnType<typeof cloudVault>>;
export type TextChat = ReturnType<typeof chatForCloud>;
export type Transport = (op: Operation) => Promise<unknown[]>;
export class SyncError extends Error {
  constructor(readonly status: number) {
    super("Cloud unavailable");
  }
}
export function transport(box: CryptoBox, signal: AbortSignal): Transport {
  return async (job) => {
    if (!box.active() || signal.aborted) throw new SyncError(401);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 30000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const r = await fetch("/api/account/sync", {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-NextChat-Account": "1",
        },
        signal: controller.signal,
        body: JSON.stringify({ owner: box.owner, ...job }),
      });
      if (!r.ok) throw new SyncError(r.status);
      const { rows } = await r.json();
      if (!Array.isArray(rows) || !box.active() || signal.aborted)
        throw new SyncError(503);
      return rows;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  };
}
function requireValid(value: unknown): asserts value {
  if (!value) throw new SyncError(422);
}
export const keyFor = (s: ChatSession) => s.cloud?.key ?? s.id;
const encoder = new TextEncoder();
async function digest(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
function canonical(chat: TextChat) {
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
function label(id: string, rev: number, kind: Kind) {
  return [id, rev, kind].join(":");
}
export async function readVersion(
  box: CryptoBox,
  send: Transport,
  id: string,
  rev: number,
) {
  const rows = await send({ op: "read", id, rev });
  if (rows.length === 0) throw new SyncError(409);
  const entry = rows[0] as Record<string, unknown>;
  requireValid(
    rows.length === 1 &&
      entry.id === id &&
      entry.rev === rev &&
      validKind(entry.kind) &&
      validPayload(entry.payload),
  );
  try {
    const raw = box.decrypt(label(id, rev, entry.kind), entry.payload);
    const chat = JSON.parse(raw) as TextChat;
    requireValid(chat.id === id && canonical(chat) === raw);
    return chat;
  } catch {
    throw new SyncError(422);
  }
}
export async function history(send: Transport, id: string) {
  const rows = await send({ op: "history", id });
  requireValid(rows.length <= 8);
  return rows.map((row) => {
    const v = row as Version;
    requireValid(
      v.id === id &&
        validRev(v.rev) &&
        validKind(v.kind) &&
        typeof v.created_at === "string" &&
        Number.isFinite(Date.parse(v.created_at)),
    );
    return v;
  });
}
async function heads(send: Transport) {
  const map = new Map<string, number>();
  let after = "";
  for (;;) {
    const rows = await send({ op: "heads", after });
    requireValid(rows.length <= 100);
    for (const item of rows) {
      const h = item as Record<string, unknown>;
      requireValid(validId(h.id) && validRev(h.rev) && !map.has(h.id));
      map.set(h.id, h.rev);
      after = h.id;
    }
    if (rows.length < 100) return map;
  }
}
export type Local = {
  sessions: () => ChatSession[];
  hidden: () => string[];
  fresh: () => ChatSession;
  apply: (sessions: ChatSession[]) => void;
  active: () => boolean;
};
export function restored(fresh: () => ChatSession, chat: TextChat) {
  return {
    ...fresh(),
    topic: chat.topic,
    messages: chat.messages.map((m) => ({ ...m })),
  } as ChatSession;
}
// Persist the base hash WITH the encrypted chat. A pending edit is a nonempty
// projection different from that base. No second queue or deletion by omission.
export async function synchronize(
  box: CryptoBox,
  send: Transport,
  local: Local,
  manualId?: string,
) {
  const guard = () => {
    if (!box.active() || !local.active()) throw new SyncError(401);
  };
  guard();
  const remote = await heads(send);
  const seen = new Set<string>();
  let conflicts = 0,
    skipped = 0,
    manual = false,
    changed = false;
  let damaged = false;
  async function download(id: string, rev: number) {
    try {
      return await readVersion(box, send, id, rev);
    } catch (e) {
      guard();
      // One corrupt version must not block other chats, nor be overwritten.
      if (!(e instanceof SyncError) || e.status !== 422) throw e;
      damaged = true;
      return null;
    }
  }
  const snapshot = local.sessions().slice();
  for (const s of snapshot) {
    const id = keyFor(s);
    requireValid(validId(id) && !seen.has(id));
    seen.add(id);
  }
  for (const s of snapshot) {
    guard();
    const id = keyFor(s),
      base = s.cloud,
      rev = remote.get(id) ?? 0;
    const projection = () => ({ ...chatForCloud(s), id });
    const data = projection();
    if (s.messages.some((m) => m.streaming) || !data.messages.length) {
      if (base || rev || s.messages.length) skipped++;
      continue;
    }
    let raw: string;
    try {
      raw = canonical(data);
    } catch {
      skipped++;
      continue;
    }
    // Also hold back an entire chat containing recognizable credentials
    // typed into free text. Never edit the original, even on a false positive.
    if (
      /(?:\b(?:sk-|sb_secret_|sb_publishable_|ghp_|github_pat_)[a-z0-9_-]{12,}|\bBearer\s+[a-z0-9_.-]{12,}|\beyJ[a-z0-9_-]{10,}\.[a-z0-9_-]+\.|(?:API[_ -]?KEY|NEXTCHAT_VAULT_SECRET|PASSWORD|ACCESS[_ -]?TOKEN)\s*[:=]\s*\S{5,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(
        raw,
      )
    ) {
      skipped++;
      continue;
    }
    const hash = await digest(raw);
    const current = () => {
      guard();
      return (
        local.sessions().includes(s) &&
        !s.messages.some((m) => m.streaming) &&
        JSON.stringify(projection()) === raw
      );
    };
    const replace = (next: ChatSession, added?: ChatSession) => {
      if (!current()) {
        changed = true;
        return;
      }
      const sessions = local.sessions().map((old) => (old === s ? next : old));
      if (added) sessions.push(added);
      local.apply(sessions);
    };
    if (!current()) {
      changed = true;
      continue;
    }
    if (base && rev < base.rev) {
      skipped++;
      continue;
    }
    const pin = manualId === s.id;
    if (rev > (base?.rev ?? 0)) {
      const other = await download(id, rev);
      if (!other) continue;
      const otherHash = await digest(canonical(other));
      if (!current()) {
        changed = true;
        continue;
      }
      if (otherHash === hash) {
        // Also reconciles a committed write whose HTTP response was lost.
        replace({ ...s, cloud: { key: id, rev, hash } });
        if (pin) changed = true;
        continue;
      }
      const cloud = { key: id, rev, hash: otherHash };
      const pure =
        s.messages.length === data.messages.length &&
        s.messages.every(
          (m) =>
            typeof m.content === "string" && !m.tools?.length && !m.audio_url,
        );
      const append = data.messages.every(
        (m, i) => JSON.stringify(m) === JSON.stringify(other.messages[i]),
      );
      if (base?.hash === hash && (pure || append)) {
        const messages = append
          ? [...s.messages, ...other.messages.slice(s.messages.length)]
          : other.messages;
        replace({
          ...s,
          cloud,
          topic: other.topic,
          messages: messages as ChatSession["messages"],
          lastUpdate: Date.now(),
          ...(!append && {
            memoryPrompt: "",
            lastSummarizeIndex: 0,
            clearContextIndex: undefined,
          }),
        });
      } else {
        // Keep the original local ID and its draft. Give the local branch a
        // new cloud key and add the remote chat without overwriting either.
        const fork = crypto.randomUUID();
        replace(
          {
            ...s,
            topic: "[本机冲突副本] " + s.topic,
            cloud: { key: fork, rev: 0, hash: "" },
          },
          { ...restored(local.fresh, other), cloud },
        );
        conflicts++;
        changed = true;
      }
      continue;
    }
    if (!pin && base?.hash === hash) continue;
    if (encoder.encode(raw).length + 40 > (maxPayload * 3) / 4) {
      skipped++;
      continue;
    }
    const kind = pin ? "manual" : "auto",
      next = rev + 1;
    const payload = box.encrypt(label(id, next, kind), raw);
    requireValid(validPayload(payload));
    const result = await send({ op: "write", id, rev: next, kind, payload });
    const ack = result[0] as Record<string, unknown>;
    requireValid(result.length === 1 && ack?.id === id && ack.rev === next);
    if (pin) manual = true;
    // A new edit during upload remains dirty against the acknowledged base.
    guard();
    if (local.sessions().includes(s)) {
      if (!current()) changed = true;
      local.apply(
        local
          .sessions()
          .map((old) =>
            old === s ? { ...old, cloud: { key: id, rev: next, hash } } : old,
          ),
      );
    } else changed = true;
  }
  for (const [id, rev] of remote) {
    guard();
    if (seen.has(id) || local.hidden().includes(id)) continue;
    const data = await download(id, rev);
    if (!data) continue;
    const hash = await digest(canonical(data));
    guard();
    if (
      local.hidden().includes(id) ||
      local.sessions().some((s) => keyFor(s) === id)
    )
      continue;
    local.apply([
      ...local.sessions(),
      { ...restored(local.fresh, data), cloud: { key: id, rev, hash } },
    ]);
  }
  if (damaged) throw new SyncError(422);
  return { conflicts, skipped, manual, changed };
}
