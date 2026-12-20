import type { ChatSession } from "../store/chat";
import { siteResponse } from "./account-client";
import { chatForCloud } from "./scope";
import {
  validId,
  validRev,
  validKind,
  validPayload,
  maxBytes,
  validTag,
  type Piece,
  type Version,
  type Kind,
  type Operation,
} from "./protocol";
import {
  SyncError,
  canonical,
  requireValid,
  digest,
  label,
  splitChat,
  parseManifest,
  reassemble,
  chunkLabel,
  groups,
  openPart,
} from "./chunks";
export { SyncError } from "./chunks";
import type { cloudVault } from "./vault";

export type CryptoBox = NonNullable<ReturnType<typeof cloudVault>>;
export type TextChat = ReturnType<typeof chatForCloud>;
export type Transport = (op: Operation) => Promise<unknown[]>;
// A local suspension has no HTTP status. Only the server can deny a request.
export class SyncPaused extends Error {}
export class SyncThrottled extends SyncError {
  constructor(readonly retryMs = 60000) {
    super(429);
  }
}

function retryDelay(header?: string | null) {
  if (!header) return 60000;
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now();
  // Never retry faster than our own one-minute budget.
  return Number.isFinite(delay) ? Math.max(60000, delay) : 60000;
}

export function transport(
  box: CryptoBox,
  signal: AbortSignal,
  revoked: () => void,
  siteBlocked: (retryMs: number) => void,
): Transport {
  return async (job) => {
    const active = () => box.active() && !signal.aborted;
    if (!active()) throw new SyncPaused();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 30000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const r = await fetch("/api/account/sync", {
        method: "POST",
        credentials: "same-origin",
        redirect: "manual",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-NextChat-Account": "1",
        },
        signal: controller.signal,
        body: JSON.stringify({ owner: box.owner, ...job }),
      });
      // A confirmed revocation applies even if a hide/cancel raced the
      // response. Each document owns one vault, never a successor's.
      if (
        (r.status === 401 || r.status === 403) &&
        r.headers?.get("X-NextChat-Revoked") === "1" &&
        box.active()
      ) {
        revoked();
        throw new SyncPaused();
      }
      // Like revocation, a received site challenge still gates this vault
      // after a local pause. A cancelled fetch without a response does not.
      if (box.active() && siteResponse(r)) {
        const retry = r.headers?.get("Retry-After");
        siteBlocked(retry ? retryDelay(retry) : 0);
        throw new SyncPaused();
      }
      if (!active()) throw new SyncPaused();
      if (r.status === 429)
        throw new SyncThrottled(retryDelay(r.headers?.get("Retry-After")));
      if (!r.ok) throw new SyncError(r.status);
      const { rows } = await r.json();
      if (!active()) throw new SyncPaused();
      if (!Array.isArray(rows) || controller.signal.aborted)
        throw new SyncError(503);
      return rows;
    } catch (e) {
      if (!active()) throw new SyncPaused();
      throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  };
}
export const keyFor = (s: ChatSession) => s.cloud?.key ?? s.id;
export async function readVersion(
  box: CryptoBox,
  send: Transport,
  id: string,
  rev: number,
  localRaw?: string,
) {
  const rows = await send({ op: "read", id, rev });
  if (!box.active()) throw new SyncPaused();
  if (rows.length === 0) throw new SyncError(409);
  const entry = rows[0] as Record<string, unknown>;
  requireValid(
    rows.length === 1 &&
      entry.id === id &&
      entry.rev === rev &&
      validKind(entry.kind) &&
      validPayload(entry.payload),
  );
  let manifest;
  try {
    manifest = parseManifest(
      box.decrypt(label(id, rev, entry.kind), entry.payload),
    );
  } catch {
    throw new SyncError(422);
  }
  const parts = new Map<string, string>();
  if (localRaw && new TextEncoder().encode(localRaw).length <= maxBytes) {
    for (const [tag, text] of (await splitChat(box, id, localRaw)).unique)
      if (manifest.tags.includes(tag)) parts.set(tag, text);
  }
  const needed = [...new Set(manifest.tags)].filter((tag) => !parts.has(tag));
  for (const tags of groups(needed)) {
    const fetched = (await send({ op: "parts", id, tags })) as Piece[];
    requireValid(fetched.length === tags.length);
    for (const piece of fetched) {
      requireValid(tags.includes(piece.tag) && !parts.has(piece.tag));
      parts.set(piece.tag, await openPart(box, id, piece));
    }
  }
  if (!box.active()) throw new SyncPaused();
  const data = await reassemble(id, manifest, parts);
  if (!box.active()) throw new SyncPaused();
  return data;
}

async function upload(
  box: CryptoBox,
  send: Transport,
  id: string,
  rev: number,
  kind: Kind,
  raw: string,
  hash: string,
  current: () => boolean,
) {
  const { unique, tags } = await splitChat(box, id, raw);
  const present = (await send({
    op: "find",
    id,
    tags: [...unique.keys()],
  })) as { tag: string }[];
  for (const row of present) {
    requireValid(validTag(row.tag) && unique.has(row.tag));
    unique.delete(row.tag);
  }
  for (const group of groups([...unique])) {
    if (!current()) return false;
    const pieces = group.map(([tag, text]) => ({
      tag,
      payload: box.encrypt(chunkLabel(id, tag), text),
    }));
    await send({ op: "stage", id, pieces });
  }
  if (!current()) return false;
  const payload = box.encrypt(
    label(id, rev, kind),
    JSON.stringify({
      v: 2,
      bytes: new TextEncoder().encode(raw).length,
      hash,
      tags,
    }),
  );
  requireValid(validPayload(payload));
  const result = await send({ op: "write", id, rev, kind, payload });
  const ack = result[0] as Record<string, unknown>;
  requireValid(result.length === 1 && ack?.id === id && ack.rev === rev);
  return true;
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
  request: Transport,
  local: Local,
  manualId?: string,
) {
  const guard = () => {
    if (!box.active() || !local.active()) throw new SyncPaused();
  };
  // Recheck around *each* batch, including paged heads, not just each chat.
  // A dropped acknowledgement is reconciled against the next remote head.
  const send: Transport = async (operation) => {
    guard();
    const result = await request(operation);
    guard();
    return result;
  };
  const remote = await heads(send);
  const seen = new Set<string>();
  let conflicts = 0,
    skipped = 0,
    manual = false,
    changed = false;
  let damaged = false;
  async function download(id: string, rev: number, localRaw?: string) {
    try {
      return await readVersion(box, send, id, rev, localRaw);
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
      const other = await download(id, rev, raw);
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
    if (new TextEncoder().encode(raw).length > maxBytes) {
      skipped++;
      continue;
    }
    const kind = pin ? "manual" : "auto",
      next = rev + 1;
    if (!(await upload(box, send, id, next, kind, raw, hash, current))) {
      changed = true;
      continue;
    }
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
