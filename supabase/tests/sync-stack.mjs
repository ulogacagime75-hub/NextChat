// node --import tsx supabase/tests/sync-stack.mjs
// In-process functional test. No network, hosted database or production secrets.
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { native, storeSql, sha } from "./native.mjs";
import "fake-indexeddb/auto";
import { NextRequest } from "next/server.js";
import account from "../../app/api/account/route.ts";
import sync from "../../app/api/account/sync/route.ts";
import vault from "../../app/account/vault.ts";
import cloud from "../../app/account/cloud.ts";
import proxyModule from "../../proxy.ts";

const db = await native();
const origin = "https://nextchat-cloud-sync-9jjw.netlify.app";
const fixture = "https://fixture.supabase.co";
const uid = "00000000-0000-4000-8000-000000000001";
const sid = "00000000-0000-4000-8000-000000000002";
const token =
  "fixture." +
  Buffer.from(JSON.stringify({ sub: uid, session_id: sid })).toString(
    "base64url",
  ) +
  ".fake";
const previous = global.fetch;
process.env = {
  NODE_ENV: "test",
  NEXTCHAT_VAULT_SECRET: "37".repeat(32),
  SUPABASE_URL: fixture,
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
  NEXTCHAT_CLOUD_SYNC: "1",
};
const query = async (q, args = []) => (await db.query(q, args)).rows;
const rpc = async (url, init) => {
  const { origin: host, pathname, searchParams } = new URL(url);
  assert.equal(host, fixture);
  assert.equal(init.headers.Authorization, "Bearer " + token);
  const body = init.body ? JSON.parse(init.body) : {};
  if (pathname === "/auth/v1/user")
    return {
      id: uid,
      email: "test@example.invalid",
      is_anonymous: false,
      email_confirmed_at: "yes",
    };
  if (pathname === "/rest/v1/nc_members")
    return query("select user_id from nc_members");
  if (pathname === "/rest/v1/rpc/nc_heads")
    return query("select * from nc_heads($1)", [body.after_id]);
  if (pathname === "/rest/v1/rpc/nc_store") {
    const {
      p_id,
      p_rev,
      p_kind,
      p_payload,
      p_tags,
      p_data,
      p_until,
      p_pin,
      p_mac,
    } = body;
    return query(storeSql, [
      p_id,
      p_rev,
      p_kind,
      p_payload,
      p_tags,
      p_data,
      p_until,
      p_pin,
      p_mac,
    ]);
  }
  if (pathname === "/rest/v1/nc_chunks") {
    assert.equal(searchParams.get("user_id"), "eq." + uid);
    const tags = searchParams.get("tag").slice(4, -1).split(",");
    const fields = searchParams.get("select") === "tag" ? "tag" : "tag,payload";
    return query(
      "select " + fields + " from nc_chunks where id=$1 and tag=any($2)",
      [searchParams.get("id").slice(3), tags],
    );
  }
  assert.equal(pathname, "/rest/v1/nc_versions");
  assert.equal(searchParams.get("user_id"), "eq." + uid);
  const id = searchParams.get("id").slice(3);
  if (searchParams.has("rev"))
    return query(
      "select id,rev,kind,payload from nc_versions where id=$1 and rev=$2",
      [id, searchParams.get("rev").slice(3)],
    );
  return query(
    "select id,rev,kind,created_at from nc_versions where id=$1 order by rev desc",
    [id],
  );
};
let cookie = token;
const request = (path, body) =>
  new NextRequest(origin + path, {
    method: "POST",
    headers: {
      origin,
      host: new URL(origin).host,
      cookie: "nc-access=" + cookie,
      "x-nextchat-account": "1",
      "content-type": "application/json",
    },
    body,
  });
try {
  await db.exec(`

 create schema auth;
 grant usage on schema auth to anon,authenticated;
 create table auth.users(id uuid primary key);
 create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
 create function auth.jwt() returns jsonb stable language sql as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid stable language sql as $$select (auth.jwt()->>'sub')::uuid$$;
 `);
  for (const name of [
    "202612130001_private_chat",
    "202612190001_session_guard",
    "202612190002_encrypted_versions",
  ])
    await db.exec(
      await readFile(
        new URL("../migrations/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    );
  await query("insert into auth.users values ($1)", [uid]);
  await query("insert into auth.sessions values ($1,$2,null)", [sid, uid]);
  await query("insert into nc_members values (1,$1)", [uid]);
  process.env.NEXTCHAT_SYNC_SIGNING_KEY = (
    await query("select encode(secret,'hex') as k from nc_private.signer")
  )[0].k;
  await db.exec("set role authenticated");
  await query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({
      sub: uid,
      session_id: sid,
      is_anonymous: false,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ]);
  let replaceCommitResponse = false;
  global.fetch = async (url, init) => {
    if (url === "/api/account/sync") {
      assert.equal(init.credentials, "same-origin");
      assert.doesNotMatch(
        init.body,
        /SYNTHETIC CHAT|test@example.invalid|PRIVATE DRAFT/,
      );
      const req = request(url, init.body);
      if (proxyModule.proxy(req).status !== 200)
        return new Response(null, { status: 403 });
      const result = await sync.POST(req);
      if (replaceCommitResponse && JSON.parse(init.body).op === "write") {
        assert.equal(result.status, 200);
        replaceCommitResponse = false;
        return new Response(null, { status: 500 });
      }
      return result;
    }
    try {
      return Response.json(await rpc(url, init));
    } catch (e) {
      // Map the database's revision conflict as PostgREST does.
      if (e.code === "23505") return new Response(null, { status: 409 });
      throw e;
    }
  };
  const r = await account.POST(
    request("/api/account", JSON.stringify({ action: "session" })),
  );
  assert.equal(r.status, 200);
  cookie = r.cookies.get("nc-access")?.value;
  assert.match(cookie, /^nc1~/);
  assert.ok(!cookie.includes(token));
  vault.unlock(await r.json());
  const box = vault.cloudVault();
  assert.equal(box.owner, uid);
  let revocations = 0;
  const send = cloud.transport(box, new AbortController().signal, () => {
    revocations++;
    vault.lock();
  });
  const device = () => {
    let state = [];
    return {
      sessions: () => state,
      apply: (v) => {
        state = v;
      },
      active: () => true,
      hidden: () => [],
      fresh: () => ({ id: crypto.randomUUID() }),
    };
  };
  const x = device(),
    y = device();
  x.apply([
    {
      id: "same",
      topic: "SYNTHETIC CHAT",
      draft: "PRIVATE DRAFT",
      messages: [
        { id: "user", role: "user", content: "SYNTHETIC CHAT", date: "now" },
      ],
    },
  ]);
  await cloud.synchronize(box, send, x);
  await cloud.synchronize(box, send, y);
  assert.deepEqual(x.sessions()[0].messages, y.sessions()[0].messages);
  assert.equal(y.sessions()[0].draft, undefined);
  y.sessions()[0].messages[0].content = "updated";
  await cloud.synchronize(box, send, y, y.sessions()[0].id);
  await cloud.synchronize(box, send, x);
  assert.equal(x.sessions()[0].messages[0].content, "updated");
  assert.equal((await cloud.history(send, "same")).length, 2);
  assert.equal(
    (await cloud.readVersion(box, send, "same", 1)).topic,
    "SYNTHETIC CHAT",
  );
  assert.doesNotMatch(
    JSON.stringify(await query("select * from nc_versions")),
    /SYNTHETIC CHAT|PRIVATE DRAFT/,
  );
  const bad = async (op) => assert.rejects(send(op), (e) => e.status === 422);
  await bad({
    op: "write",
    id: "same",
    rev: 3,
    kind: "auto",
    payload: "a".repeat(120),
  });
  await bad({
    op: "stage",
    id: "same",
    pieces: [{ tag: "1".repeat(64), payload: "a".repeat(120) }],
  });
  const long = Array.from(
    { length: 14 },
    (_, i) => String(i) + "长对话🙂".repeat(9000),
  ).join("");
  x.sessions()[0].messages[0].content = long;
  let held;
  await assert.rejects(
    cloud.synchronize(
      box,
      async (op) => {
        if (op.op === "write") {
          held = op;
          throw Error("offline");
        }
        return send(op);
      },
      x,
    ),
    /offline/,
  );
  assert.equal((await cloud.history(send, "same")).length, 2);
  const admin = await db.connectPeer();
  const corrupt = async (fn) => {
    const row = (
      await query(
        "select tag,payload from nc_chunks where length(payload)>100000 limit 1",
      )
    )[0];
    await admin.query(
      "update nc_chunks set payload=repeat('a',120) where tag=$1",
      [row.tag],
    );
    try {
      await fn();
    } finally {
      await admin.query("update nc_chunks set payload=$2 where tag=$1", [
        row.tag,
        row.payload,
      ]);
    }
  };
  await corrupt(() => bad(held));
  assert.equal((await cloud.history(send, "same")).length, 2);
  await cloud.synchronize(
    box,
    async (op) => {
      assert.notEqual(op.op, "stage");
      return send(op);
    },
    x,
  );
  await cloud.synchronize(box, send, y);
  assert.equal(y.sessions()[0].messages[0].content === long, true);
  assert.equal(
    (await cloud.readVersion(box, send, "same", 1)).messages[0].content,
    "SYNTHETIC CHAT",
  );
  // Drive the real limiter to 429 with local fixture calls, then simulate its
  // next window. No waiting or network and no change to production thresholds.
  let throttled = false;
  for (let n = 0; n < 49; n++) {
    try {
      await send({ op: "heads", after: "" });
    } catch (e) {
      assert.equal(e.status, 429);
      throttled = true;
      break;
    }
  }
  assert.equal(throttled, true);
  const now = Date.now;
  try {
    Date.now = () => now() + 61000;
    await send({ op: "heads", after: "" });
  } finally {
    Date.now = now;
  }
  // Full 8 MiB with distinct blocks, no compression or dedup shortcut.
  const big = device();
  const projected = {
    id: "max",
    topic: "max",
    messages: [{ id: "m", role: "user", date: "d", content: "" }],
  };
  const size = 8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(projected));
  const unique = randomBytes(Math.ceil(size / 2))
    .toString("hex")
    .slice(0, size);
  projected.messages[0].content = unique;
  assert.equal(Buffer.byteLength(JSON.stringify(projected)), 8 * 1024 * 1024);
  big.hidden = () => ["same"];
  big.apply([projected]);
  // Drop two responses after the DB commits. Recreate client state on retry.
  const staged = new Set();
  let writes = 0,
    batches = 0;
  const interrupted = async (op) => {
    if (op.op === "write") writes++;
    const response = await send(op);
    if (op.op === "stage") {
      batches++;
      for (const p of op.pieces) {
        assert.equal(staged.has(p.tag), false);
        staged.add(p.tag);
      }
      if (staged.size === 4) throw Error("lost first batch response");
    }
    return response;
  };
  await assert.rejects(
    cloud.synchronize(box, interrupted, big),
    /lost first batch/,
  );
  assert.equal(staged.size, 4);
  assert.equal(
    (await query("select from nc_versions where id='max'")).length,
    0,
  );
  assert.equal((await query("select from nc_chunks where id='max'")).length, 4);
  const restarted = device();
  restarted.hidden = big.hidden;
  restarted.apply(structuredClone(big.sessions()));
  replaceCommitResponse = true;
  await assert.rejects(
    cloud.synchronize(box, interrupted, restarted),
    (e) => e.status === 500,
  );
  assert.equal(replaceCommitResponse, false);
  await cloud.synchronize(box, interrupted, restarted);
  assert.equal(batches, 8);
  assert.equal(staged.size, 32);
  assert.equal(writes, 1);
  assert.equal(restarted.sessions()[0].cloud.rev, 1);
  assert.equal(
    (await query("select from nc_versions where id='max'")).length,
    1,
  );
  assert.equal(
    (await query("select tag from nc_chunks where id='max'")).length,
    32,
  );
  const rebuilt = await cloud.readVersion(box, send, "max", 1);
  assert.equal(sha(rebuilt.messages[0].content), sha(unique));
  assert.equal(rebuilt.messages[0].content.length, unique.length);
  console.log(
    "PASS 8 MiB round trip, 4 + 28 distinct chunks after restart, one publish after lost response, intact SHA-256",
  );
  // The other client commits after x has staged but before x can publish.
  // Use a fresh limiter window for the synthetic race.
  try {
    Date.now = () => now() + 122000;
    // Only advance the limiter. Keep proof expiry aligned with PostgreSQL.
    await send({ op: "heads", after: "" });
  } finally {
    Date.now = now;
  }
  x.hidden = y.hidden = () => ["max"];
  x.sessions()[0].messages[0].content = "local fork";
  x.sessions()[0].draft = "PRIVATE DRAFT";
  y.sessions()[0].messages[0].content = "peer edit";
  const race = async (op) => {
    if (op.op === "write") await cloud.synchronize(box, send, y);
    return send(op);
  };
  await assert.rejects(
    cloud.synchronize(box, race, x),
    (e) => e.status === 409,
  );
  assert.equal((await cloud.synchronize(box, send, x)).conflicts, 1);
  await cloud.synchronize(box, send, x);
  await cloud.synchronize(box, send, y);
  for (const client of [x, y]) {
    assert.equal(client.sessions().length, 2);
    const fork = client.sessions().find((s) => cloud.keyFor(s) !== "same");
    const peer = client.sessions().find((s) => cloud.keyFor(s) === "same");
    assert.equal(fork.messages[0].content, "local fork");
    assert.equal(fork.draft, client === x ? "PRIVATE DRAFT" : undefined);
    assert.equal(peer.messages[0].content, "peer edit");
    assert.equal(peer.draft, undefined);
    assert.equal(peer.cloud.rev, 4);
    assert.equal(fork.cloud.rev, 1);
  }
  console.log(
    "PASS stale commit rejected, encrypted fork converges on both clients, draft stays local",
  );
  assert.equal(revocations, 0);
  await db.exec(
    "reset role; delete from auth.sessions; set role authenticated",
  );
  await assert.rejects(
    send({ op: "heads", after: "" }),
    (e) => e instanceof cloud.SyncPaused,
  );
  assert.equal(revocations, 1);
  assert.equal(box.active(), false);
  assert.equal(vault.cloudVault(), undefined);
  process.env.PHONE_CHECK_ONLY_BUILD = "1";
  assert.equal(
    (await sync.POST(request("/api/account/sync", "{}"))).status,
    403,
  );
  assert.equal(
    proxyModule.proxy(request("/api/account/sync", "{}")).status,
    403,
  );
  console.log(
    "PASS mock Auth/REST + real routes, encrypted clients, PostgreSQL policies, revision recovery and revoked access",
  );
} finally {
  vault.lock();
  global.fetch = previous;
  await db.close();
}
