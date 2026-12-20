// Offline only. Do not point this harness at a hosted database.
import { native, sha, storeSql, sign } from "./native.mjs";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const db = await native();
const sql = (s, p = []) => db.query(s, p);
const migration = async (file) =>
  db.exec(
    await readFile(
      new URL("../migrations/" + file + ".sql", import.meta.url),
      "utf8",
    ),
  );
const [a, b, c, sa, sb, sc] = [1, 2, 3, 4, 5, 6].map(
  (i) => "00000000-0000-4000-8000-00000000000" + i,
);
const login = async (id, sid, extra = {}, conn = db) => {
  await conn.query("reset role; set role " + (id ? "authenticated" : "anon"));
  await conn.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({
      sub: id,
      session_id: sid,
      is_anonymous: false,
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...extra,
    }),
  ]);
};
const count = async (s) => (await sql(s)).rows.length;
const denied = async (s, p = [], code = "42501") =>
  assert.rejects(sql(s, p), (e) => e.code === code);
try {
  await db.exec(`

 create schema auth;
 grant usage on schema auth to anon,authenticated;
 create table auth.users(id uuid primary key);
 create table auth.sessions(id uuid primary key,user_id uuid not null,not_after timestamptz);
 create function auth.jwt() returns jsonb stable language sql as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid stable language sql as $$select (auth.jwt()->>'sub')::uuid$$;
 create function public.rls_auto_enable() returns event_trigger language plpgsql security definer set search_path='' as $$
 declare obj record;
 begin
   for obj in select * from pg_event_trigger_ddl_commands() where schema_name='public' and object_type='table'
   loop execute format('alter table %s enable row level security',obj.object_identity); end loop;
 end $$;
 create event trigger nc_test on ddl_command_end when tag in ('CREATE TABLE') execute function public.rls_auto_enable();
 `);
  await migration("202612130001_private_chat");
  await migration("202612190001_session_guard");
  await db.exec("create table public.probe(id int)");
  assert.equal(
    (
      await sql(
        "select relrowsecurity from pg_class where oid='public.probe'::regclass",
      )
    ).rows[0].relrowsecurity,
    true,
  );
  for (const role of ["anon", "authenticated"])
    assert.equal(
      (
        await sql(
          "select has_function_privilege($1,'public.rls_auto_enable()','execute') ok",
          [role],
        )
      ).rows[0].ok,
      false,
    );
  await sql("insert into auth.users values ($1),($2),($3)", [a, b, c]);
  await sql("insert into nc_members values (1,$1),(2,$2)", [a, b]);
  await sql(
    "insert into auth.sessions values ($1,$2,null),($3,$4,null),($5,$6,null)",
    [sa, a, sb, b, sc, c],
  );
  await login(a, sa);
  assert.equal(await count("select * from nc_members"), 1);
  await sql("insert into nc_sessions(id,topic) values ('only','a')");
  await denied("select * from auth.sessions");
  for (const [id, sid, flags] of [
    [a, null],
    [a, sb],
    [a, sa, { exp: 1 }],
    [a, sa, { is_anonymous: true }],
    [c, sc],
  ]) {
    await login(id, sid, flags);
    assert.equal(await count("select * from nc_members"), 0);
    assert.equal(await count("select * from nc_sessions"), 0);
    await denied("insert into nc_sessions(id,topic) values ('no','no')");
  }
  await db.exec(
    "reset role; update auth.sessions set not_after=now()-interval '1 second'",
  );
  await login(a, sa);
  assert.equal(await count("select * from nc_members"), 0);
  await db.exec("reset role; update auth.sessions set not_after=null");
  await sql("delete from auth.sessions where id=$1", [sa]);
  await login(a, sa);
  assert.equal(await count("select * from nc_members"), 0);
  assert.equal(
    await count("update nc_sessions set topic='no' returning id"),
    0,
  );
  await db.exec("reset role");
  await sql("insert into auth.sessions values ($1,$2,null)", [sa, a]);
  console.log(
    "PASS local trigger, grants, expiry, revoked, missing and cross-user sessions",
  );
  await migration("202612190002_encrypted_versions");
  const key = (await sql("select secret from nc_private.signer")).rows[0]
    .secret;
  const stage = (
    user = a,
    sid = sa,
    id = "same",
    value = "a".repeat(120),
    pin,
  ) => sign(key, user, sid, id, 0, "stage", "", [sha(value)], [value], pin);
  const publish = (
    rev,
    kind = "auto",
    user = a,
    sid = sa,
    id = "same",
    value = "a".repeat(120),
    pin,
  ) =>
    sign(
      key,
      user,
      sid,
      id,
      rev,
      kind,
      "m".repeat(180),
      [sha(value)],
      [sha(value)],
      pin,
    );
  const call = (args, conn = db) => conn.query(storeSql, args);
  const heads = async () => (await sql("select * from nc_heads('')")).rows;
  for (const [u, s] of [
    [a, sa],
    [b, sb],
  ]) {
    await login(u, s);
    await denied("select * from nc_private.signer");
    await denied("insert into nc_versions default values");
    await denied("insert into nc_chunks default values");
    await denied("delete from nc_versions");
    await denied("update nc_chunks set payload='x'");
    await call(stage(u, s));
    assert.deepEqual(await heads(), []);
    await call(publish(1, "auto", u, s));
    assert.deepEqual(await heads(), [{ id: "same", rev: 1 }]);
    assert.deepEqual(
      (await sql("select distinct user_id from nc_chunks")).rows,
      [{ user_id: u }],
    );
  }
  await denied(storeSql, publish(2));
  await login(a, sa);
  for (const [i, value] of [
    [0, "unrelated"],
    [1, 3],
    [2, "manual"],
    [3, "x".repeat(180)],
    [4, [sha("other")]],
    [5, [sha("other")]],
    [8, "0".repeat(64)],
  ]) {
    const change = publish(2);
    change[i] = value;
    await denied(storeSql, change);
  }
  await denied(
    storeSql,
    publish(2, "auto", a, sa, "same", "x".repeat(120)),
    "PT422",
  );
  await denied(
    storeSql,
    publish(2, "auto", a, sa, "same", undefined, sha("wrong")),
    "PT422",
  );
  await denied(
    storeSql,
    sign(
      key,
      a,
      sa,
      "same",
      2,
      "auto",
      "m".repeat(180),
      [sha("a".repeat(120))],
      [sha("wrong bytes")],
    ),
    "PT422",
  );
  await denied(
    storeSql,
    sign(
      key,
      a,
      sa,
      "same",
      2,
      "auto",
      "m".repeat(180),
      [sha("a")],
      [sha("a")],
      sha("pin"),
      Math.floor(Date.now() / 1000) - 5,
    ),
  );
  await denied(storeSql, publish(3), "23505");
  for (let i = 2; i <= 12; i++)
    await call(publish(i, i % 3 === 0 ? "manual" : "auto"));
  const versions = async () =>
    (await sql("select rev,kind from nc_versions order by rev")).rows;
  const prior = await versions();
  assert.equal(prior.filter((v) => v.kind === "manual").length, 2);
  assert.equal(prior.filter((v) => v.kind === "auto").length, 6);
  await sql("begin");
  await call(publish(13));
  await sql("rollback");
  assert.deepEqual(await versions(), prior);
  const peer = await db.connectPeer(),
    admin = await db.connectPeer();
  // A second device has its own active Auth session for the same member.
  const sa2 = "00000000-0000-4000-8000-000000000007";
  await admin.query("insert into auth.sessions values ($1,$2,null)", [sa2, a]);
  await login(a, sa2, {}, peer);
  const fromPeer = (rev) => publish(rev, "auto", a, sa2);
  const peerDenied = (args) =>
    assert.rejects(call(args, peer), (e) => e.code === "42501");
  await peerDenied(stage(a, sa, "foreignSession"));
  await peerDenied(publish(13));
  await denied(storeSql, fromPeer(13));
  assert.equal(
    await count("select from nc_chunks where id='foreignSession'"),
    0,
  );
  assert.deepEqual(await versions(), prior);
  async function blocked() {
    for (let i = 0; i < 100; i++) {
      const r = await admin.query(
        "select cardinality(pg_blocking_pids($1)) as n",
        [peer.processID],
      );
      if (r.rows[0].n) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error("expected a real blocked writer");
  }
  await sql("begin");
  await call(publish(13));
  const race = assert.rejects(
    call(fromPeer(13), peer),
    (e) => e.code === "23505",
  );
  await blocked();
  await sql("commit");
  await race;
  assert.deepEqual(await heads(), [{ id: "same", rev: 13 }]);
  await sql("begin");
  await call(publish(14));
  const signed14 = fromPeer(14);
  const retry = call(signed14, peer);
  await blocked();
  await sql("rollback");
  await retry;
  await assert.rejects(call(signed14, peer), (e) => e.code === "23505");
  assert.deepEqual(await heads(), [{ id: "same", rev: 14 }]);
  await sql("begin");
  await sql(
    "select pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0))",
  );
  const signed15 = fromPeer(15);
  const revoked = peerDenied(signed15);
  await blocked();
  await admin.query("delete from auth.sessions where id=$1", [sa2]);
  await sql("commit");
  await revoked;
  await peerDenied(signed15);
  for (const table of ["nc_chunks", "nc_versions", "nc_heads('')"])
    assert.equal((await peer.query("select * from " + table)).rowCount, 0);
  assert.deepEqual(await heads(), [{ id: "same", rev: 14 }]);
  await sql("begin");
  await call(publish(15));
  await sql("rollback");
  await login(a, sa, {}, peer);
  console.log(
    "PASS distinct same-user sessions, proof binding, replay denial and independent revocation",
  );
  for (const [u, s, extra] of [
    [c, sc],
    [a, sb],
    [a, sa, { exp: 1 }],
    [a, sa, { is_anonymous: true }],
  ]) {
    await login(u, s, extra);
    assert.deepEqual(await heads(), []);
    await denied(storeSql, stage(u, s));
  }
  await login(null);
  await denied("select * from nc_chunks");
  await denied(storeSql, publish(15));
  await login(b, sb);
  await admin.query("delete from nc_members where user_id=$1", [b]);
  assert.deepEqual(await heads(), []);
  await denied(storeSql, stage(b, sb));
  await admin.query("insert into nc_members values (2,$1)", [b]);
  assert.deepEqual(await heads(), [{ id: "same", rev: 1 }]);
  console.log(
    "PASS real two-connection blocking, CAS, rollback, revoke while queued, forged proofs, pin, RLS and retention",
  );
  // Full-size budgets with synthetic large payloads and independent clients.
  await login(a, sa);
  const large = "Z".repeat(349500);
  const before = await versions();
  for (let i = 0; i < 190; i++) {
    const id = "large" + i;
    await call(stage(a, sa, id, large));
    await call(publish(1, "auto", a, sa, id, large));
  }
  await call(stage(a, sa, "same", large));
  await call(stage(a, sa, "last", large));
  await sql("begin");
  await call(publish(1, "auto", a, sa, "last", large));
  const overflow = assert.rejects(
    call(publish(15, "auto", a, sa, "same", large), peer),
    (e) => e.code === "PT413",
  );
  await blocked();
  await sql("commit");
  await overflow;
  assert.deepEqual(
    (await sql("select rev,kind from nc_versions where id='same' order by rev"))
      .rows,
    before,
  );
  assert.equal(await count("select from nc_chunks where id='same'"), 2);
  for (let i = 0; i < 34; i++) await call(stage(a, sa, "pending" + i, large));
  await denied(storeSql, stage(a, sa, "overflow", large), "PT413");
  assert.equal(await count("select from nc_versions"), 199);
  await admin.query(
    "update nc_chunks set staged_at=now()-interval '25 hours' where user_id=$1",
    [a],
  );
  await call(stage(a, sa, "new", large));
  assert.equal(
    await count("select from nc_chunks where id like 'pending%'"),
    0,
  );
  assert.equal(await count("select from nc_chunks where id='same'"), 1);
  await login(b, sb);
  await call(stage(b, sb, "independent", large));
  await call(publish(1, "auto", b, sb, "independent", large));
  console.log(
    "PASS 64 MiB quota failure rolls back pruning, 12 MiB pending quota, separate account budgets",
  );
} finally {
  await db.close();
}
