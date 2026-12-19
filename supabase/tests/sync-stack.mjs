// node --import tsx supabase/tests/sync-stack.mjs
// In-process functional test. No network, hosted database or production secrets.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import "fake-indexeddb/auto";
import { NextRequest } from "next/server.js";
import account from "../../app/api/account/route.ts";
import sync from "../../app/api/account/sync/route.ts";
import vault from "../../app/account/vault.ts";
import cloud from "../../app/account/cloud.ts";
import proxyModule from "../../proxy.ts";

const db = new PGlite();
const origin = "https://nextchat-cloud-sync-9jjw.netlify.app";
const fixture = "https://fixture.supabase.co";
const uid = "00000000-0000-4000-8000-000000000001";
const sid = "00000000-0000-4000-8000-000000000002";
const token = "synthetic-only";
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
  assert.equal(pathname, "/rest/v1/nc_versions");
  if (init.method === "POST") {
    assert.equal(init.headers.Prefer, "return=representation");
    assert.deepEqual(Object.keys(body).sort(), [
      "id",
      "kind",
      "payload",
      "rev",
    ]);
    return query(
      "insert into nc_versions(id,rev,kind,payload) values ($1,$2,$3,$4) returning id,rev",
      [body.id, body.rev, body.kind, body.payload],
    );
  }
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
const request = (path, body) =>
  new NextRequest(origin + path, {
    method: "POST",
    headers: {
      origin,
      host: new URL(origin).host,
      cookie: "nc-access=" + token,
      "x-nextchat-account": "1",
      "content-type": "application/json",
    },
    body,
  });
try {
  await db.exec(`
 create role anon nologin;
 create role authenticated nologin;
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
  await db.exec("set role authenticated");
  await query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({
      sub: uid,
      session_id: sid,
      is_anonymous: false,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ]);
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
      return sync.POST(req);
    }
    return Response.json(await rpc(url, init));
  };
  const r = await account.POST(
    request("/api/account", JSON.stringify({ action: "session" })),
  );
  assert.equal(r.status, 200);
  vault.unlock(await r.json());
  const box = vault.cloudVault();
  assert.equal(box.owner, uid);
  const send = cloud.transport(box, new AbortController().signal);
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
  await db.exec(
    "reset role; delete from auth.sessions; set role authenticated",
  );
  await assert.rejects(
    send({ op: "heads", after: "" }),
    (e) => e.status === 401,
  );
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
