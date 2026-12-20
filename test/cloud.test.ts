/** @jest-environment node */
import "fake-indexeddb/auto";
import { jest } from "@jest/globals";
import {
  synchronize,
  SyncError,
  SyncPaused,
  readVersion,
  restored,
  history,
  type Transport,
  type Local,
} from "../app/account/cloud";
import type { ChatSession } from "../app/store/chat";
import type { Envelope } from "../app/account/protocol";

async function device(n = 1) {
  jest.resetModules();
  const vault = await import("../app/account/vault");
  vault.unlock({
    id: "00000000-0000-4000-8000-00000000000" + n,
    vault: String(n).repeat(64),
    email: "device@example.invalid",
    cloud: true,
  });
  const box = vault.cloudVault()!;
  let sessions: ChatSession[] = [];
  const hidden: string[] = [];
  const state: Local = {
    sessions: () => sessions,
    apply: (v) => {
      sessions = v;
    },
    hidden: () => hidden,
    active: () => true,
    fresh: () => chat(crypto.randomUUID(), ""),
  };
  return {
    vault,
    box,
    state,
    hidden,
    first: () => sessions[0],
    pull: (send: Transport, manual?: string) =>
      synchronize(box, send, state, manual),
  };
}
function chat(id = "one", text = "第一条") {
  return {
    id,
    topic: "标题",
    config: { apiKey: "private-key" },
    messages: text
      ? [{ id: "m", date: "today", role: "user", content: text }]
      : [],
  } as unknown as ChatSession;
}
function server() {
  const rows: Envelope[] = [];
  const chunks = new Map<string, string>();
  const send: Transport = async (job) => {
    const latest = new Map(rows.map((r) => [r.id, r]));
    if (job.op === "heads")
      return [...latest.values()]
        .filter((r) => r.id > job.after)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, 100)
        .map(({ id, rev }) => ({ id, rev }));
    if (job.op === "history")
      return rows
        .filter((r) => r.id === job.id)
        .map((r) => ({ ...r, created_at: "2026-12-19T00:00:00Z" }))
        .reverse();
    if (job.op === "read")
      return rows.filter((r) => r.id === job.id && r.rev === job.rev);
    if (job.op === "stage") {
      for (const p of job.pieces) chunks.set(p.tag, p.payload);
      return [];
    }
    if (job.op !== "write")
      return job.tags
        .filter((t) => chunks.has(t))
        .map((tag) => ({ tag, payload: chunks.get(tag) }));
    if (job.rev !== (latest.get(job.id)?.rev ?? 0) + 1)
      throw new SyncError(409);
    rows.push({ ...job });
    return [{ id: job.id, rev: job.rev }];
  };
  return { rows, send, chunks };
}
test("encrypted round trip, edit, duplicate suppression, no old stores", async () => {
  const x = await device(),
    y = await device(),
    { send, rows } = server();
  const item = chat();
  item.messages.push({
    ...item.messages[0],
    id: "secret",
    isMcpResponse: true,
    content: "private-key",
  });
  x.state.apply([item]);
  await x.pull(send);
  await x.pull(send);
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/第一条|标题|private-key/);
  await y.pull(send);
  expect(y.first().messages).toHaveLength(1);
  expect(y.first().messages[0].content).toBe("第一条");
  expect(y.first().id).not.toBe("one");
  y.first().messages[0].content = "新内容";
  await y.pull(send);
  await x.pull(send);
  expect(
    x.state.sessions().some((s) => s.messages[0].content === "新内容"),
  ).toBe(true);
  expect(
    x.state.sessions().some((s) => s.messages.some((m) => m.isMcpResponse)),
  ).toBe(true);
});
test("interrupted upload, lost acknowledgment, page restart and offline retries are idempotent", async () => {
  const x = await device(),
    { send, rows } = server();
  x.state.apply([chat()]);
  await expect(
    x.pull(async () => {
      throw Error("offline");
    }),
  ).rejects.toThrow();
  await expect(
    x.pull(async (op) => {
      const r = await send(op);
      if (op.op === "write") throw Error("disconnected");
      return r;
    }),
  ).rejects.toThrow();
  expect(rows).toHaveLength(1);
  const resumed = await device();
  resumed.state.apply(JSON.parse(JSON.stringify(x.state.sessions())));
  await resumed.pull(send);
  expect(resumed.first().cloud?.rev).toBe(1);
  expect(rows).toHaveLength(1);
  resumed.first().messages[0].content = "second";
  await resumed.pull(send);
  expect(rows).toHaveLength(2);
});
test("two simultaneous edits preserve both branches and the original local ID", async () => {
  const x = await device(),
    y = await device(),
    { send, rows } = server();
  x.state.apply([chat()]);
  await x.pull(send);
  await y.pull(send);
  const before = y.first().id;
  x.first().messages[0].content = "A";
  y.first().messages[0].content = "B";
  await x.pull(send);
  expect((await y.pull(send)).conflicts).toBe(1);
  expect(y.first().id).toBe(before);
  await y.pull(send);
  await x.pull(send);
  expect(
    x.state
      .sessions()
      .map((s) => s.messages[0].content)
      .sort(),
  ).toEqual(["A", "B"]);
  expect(rows).toHaveLength(3);
});
test("a race writing the same revision fails closed and retries as a conflict", async () => {
  const x = await device(),
    y = await device(),
    { send } = server();
  x.state.apply([chat()]);
  y.state.apply([chat("one", "other")]);
  await expect(
    y.pull(async (op) => {
      if (op.op === "write") await x.pull(send);
      return send(op);
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect((await y.pull(send)).conflicts).toBe(1);
});
test("no empty overwrite, no propagation of deletion, hidden chats stay hidden", async () => {
  const x = await device(),
    { send, rows } = server();
  x.state.apply([chat()]);
  await x.pull(send);
  x.first().messages = [];
  expect((await x.pull(send)).skipped).toBe(1);
  x.hidden.push("one");
  x.state.apply([]);
  await x.pull(send);
  expect(rows).toHaveLength(1);
  expect(x.state.sessions()).toEqual([]);
  const y = await device();
  await y.pull(send);
  expect(y.first().messages).toHaveLength(1);
});
test("owner, revision, kind and ciphertext substitution fail authentication", async () => {
  const x = await device(),
    y = await device(2),
    { send, rows } = server();
  x.state.apply([chat()]);
  await x.pull(send);
  await expect(y.pull(send)).rejects.toMatchObject({ status: 422 });
  for (const change of [
    { kind: "manual" },
    { payload: "a".repeat(120) },
    { rev: 2 },
    { id: "two" },
  ]) {
    const fake = { ...rows[0], ...change };
    await expect(
      readVersion(x.box, async () => [fake], fake.id, fake.rev),
    ).rejects.toMatchObject({ status: 422 });
  }
  expect(y.state.sessions()).toEqual([]);
});
test("abort a stale download after logout without applying any result", async () => {
  const x = await device(),
    y = await device(),
    { send } = server();
  x.state.apply([chat()]);
  await x.pull(send);
  await expect(
    y.pull(async (op) => {
      const r = await send(op);
      if (op.op === "read") y.vault.lock();
      return r;
    }),
  ).rejects.toThrow();
  expect(y.state.sessions()).toHaveLength(0);
});
test("manual and automatic history, preview and restore to a fresh copy", async () => {
  const x = await device(),
    { send, rows } = server();
  x.state.apply([chat()]);
  expect((await x.pull(send, "one")).manual).toBe(true);
  x.first().messages[0].content = "now";
  await x.pull(send);
  const versions = await history(send, "one");
  expect(versions.map((v) => v.kind)).toEqual(["auto", "manual"]);
  const data = await readVersion(x.box, send, "one", 1);
  const copy = restored(x.state.fresh, data);
  expect(copy.id).not.toBe("one");
  expect(copy.cloud).toBeUndefined();
  expect(copy.messages[0].content).toBe("第一条");
  expect(x.first().messages[0].content).toBe("now");
  rows[0].payload = "a".repeat(120);
  await expect(readVersion(x.box, send, "one", 1)).rejects.toThrow();
  expect(x.state.sessions()).toHaveLength(1);
});
test("mid-flight edits remain pending and over-limit chats never truncate", async () => {
  const x = await device(),
    { send, rows } = server();
  x.state.apply([chat(), chat("large", "文".repeat(2800000))]);
  const r = await x.pull(async (op) => {
    if (op.op === "write") x.first().messages[0].content = "updated";
    return send(op);
  });
  expect(r.changed).toBe(true);
  expect(r.skipped).toBe(1);
  await x.pull(send);
  expect(rows.map((r) => r.rev)).toEqual([1, 2]);
  expect((await readVersion(x.box, send, "one", 2)).messages[0].content).toBe(
    "updated",
  );
});
test("pagination over 100 sessions and no orphan upload on missing cloud head", async () => {
  const x = await device(),
    y = await device(),
    { send, rows } = server();
  x.state.apply(Array.from({ length: 102 }, (_, i) => chat("c" + i)));
  await x.pull(send);
  await y.pull(send);
  expect(y.state.sessions()).toHaveLength(102);
  rows.splice(0);
  expect((await y.pull(send)).skipped).toBe(102);
  expect(rows).toHaveLength(0);
});
test("an unreadable version cannot overwrite local data or block unrelated chats", async () => {
  const x = await device(),
    y = await device(),
    { send, rows } = server();
  x.state.apply([chat("a"), chat("b")]);
  await x.pull(send);
  rows[0].payload = "a".repeat(120);
  await expect(y.pull(send)).rejects.toMatchObject({ status: 422 });
  expect(y.state.sessions().map((s) => s.cloud?.key)).toEqual(["b"]);
  expect(rows).toHaveLength(2);
});
test("suspicious credentials in free text or title leave the entire session local", async () => {
  const x = await device(),
    { send, rows } = server();
  const item = chat("a", "API_KEY=example_only_value");
  x.state.apply([
    item,
    { ...chat("b"), topic: "Bearer synthetic_fixture_only" },
    chat("allowed"),
  ]);
  expect((await x.pull(send)).skipped).toBe(2);
  expect(rows.map((r) => r.id)).toEqual(["allowed"]);
  expect(x.first().messages[0].content).toBe("API_KEY=example_only_value");
});

test("UTF-8 chunks, interrupted multi-batch staging and incremental upload/download", async () => {
  const x = await device(),
    y = await device();
  const { send, rows, chunks } = server();
  const text = Array.from(
    { length: 16 },
    (_, i) => String(i) + "长记录🧭".repeat(9500),
  ).join("");
  x.state.apply([chat("long", text)]);
  let staged = 0;
  await expect(
    x.pull(async (job) => {
      const out = await send(job);
      if (job.op === "stage") {
        staged += job.pieces.length;
        throw Error("interrupted");
      }
      return out;
    }),
  ).rejects.toThrow("interrupted");
  expect(staged).toBe(4);
  expect(rows).toHaveLength(0);
  await y.pull(send);
  expect(y.state.sessions()).toHaveLength(0);
  await x.pull(async (job) => {
    if (job.op === "stage") staged += job.pieces.length;
    return send(job);
  });
  expect(chunks.size).toBeGreaterThan(4);
  expect(staged).toBe(chunks.size);
  await y.pull(send);
  expect(y.first().messages[0].content === text).toBe(true);
  x.first().messages[0].content = text + "\uFEFF追加✅";
  let up = 0,
    down = 0;
  await x.pull(async (job) => {
    if (job.op === "stage") up += job.pieces.length;
    return send(job);
  });
  await y.pull(async (job) => {
    if (job.op === "parts") down += job.tags.length;
    return send(job);
  });
  expect([up, down]).toEqual([1, 1]);
  expect(y.first().messages[0].content === text + "\uFEFF追加✅").toBe(true);
  expect(
    (await readVersion(y.box, send, "long", 1)).messages[0].content === text,
  ).toBe(true);
}, 30000);

test("missing, swapped and malformed parts cannot replace an existing local version", async () => {
  const x = await device(),
    y = await device();
  const { send, rows } = server();
  x.state.apply([chat()]);
  await x.pull(send);
  await y.pull(send);
  x.first().messages[0].content = "多段".repeat(160000);
  await x.pull(send);
  for (const change of ["missing", "substituted", "broken"]) {
    await expect(
      y.pull(async (job) => {
        const data = await send(job);
        if (job.op !== "parts") return data;
        if (change === "missing") return data.slice(1);
        const [a, b] = data as { tag: string; payload: string }[];
        return [
          {
            ...a,
            payload: change === "substituted" ? b.payload : "X".repeat(120),
          },
          ...data.slice(1),
        ];
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(y.first().messages[0].content).toBe("第一条");
    expect(y.first().cloud?.rev).toBe(1);
  }
  const entry = rows[1];
  const label = "manifest-v2:one:2:auto";
  const m = JSON.parse(x.box.decrypt(label, entry.payload));
  for (const changed of [
    { hash: "1".repeat(64) },
    { bytes: m.bytes - 1 },
    { tags: m.tags.slice().reverse() },
  ]) {
    entry.payload = x.box.encrypt(label, JSON.stringify({ ...m, ...changed }));
    await expect(readVersion(y.box, send, "one", 2)).rejects.toMatchObject({
      status: 422,
    });
  }
  expect(y.first().cloud?.rev).toBe(1);
}, 30000);

test("exact 8 MiB canonical UTF-8 roundtrip, duplicate reuse and one-byte overflow protection", async () => {
  const x = await device(),
    { send, chunks, rows } = server();
  const sample = chat("full", "_");
  const metadata =
    Buffer.byteLength(
      JSON.stringify({
        id: sample.id,
        topic: sample.topic,
        messages: sample.messages,
      }),
    ) - 1;
  const text = "a".repeat(8 * 1024 * 1024 - metadata);
  sample.messages[0].content = text;
  x.state.apply([sample]);
  expect((await x.pull(send)).skipped).toBe(0);
  expect(chunks.size).toBe(3);
  expect(
    (await readVersion(x.box, send, "full", 1)).messages[0].content === text,
  ).toBe(true);
  x.first().messages[0].content = text + "x";
  expect((await x.pull(send)).skipped).toBe(1);
  expect(rows).toHaveLength(1);
  expect((x.first().messages[0].content as string).length).toBe(
    text.length + 1,
  );
}, 30000);

test("a successful heads response after a local pause never impersonates a 401", async () => {
  const deviceA = await device();
  deviceA.state.apply([chat()]);
  let active = true;
  deviceA.state.active = () => active;
  const jobs: string[] = [];
  await expect(
    deviceA.pull(async (op) => {
      jobs.push(op.op);
      active = false;
      return [];
    }),
  ).rejects.toBeInstanceOf(SyncPaused);
  expect(jobs).toEqual(["heads"]);
  expect(deviceA.first().cloud).toBeUndefined();
});

test("a pause during a committed write reconciles without a duplicate version", async () => {
  const x = await device();
  const { send, rows } = server();
  x.state.apply([chat()]);
  let active = true;
  x.state.active = () => active;
  await expect(
    x.pull(async (op) => {
      const results = await send(op);
      if (op.op === "write") active = false;
      return results;
    }),
  ).rejects.toBeInstanceOf(SyncPaused);
  expect(x.first().cloud).toBeUndefined();
  expect(rows).toHaveLength(1);
  active = true;
  await x.pull(send);
  expect(x.first().cloud?.rev).toBe(1);
  expect(rows).toHaveLength(1);
});
