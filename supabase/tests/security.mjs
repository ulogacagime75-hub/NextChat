// Offline only. Do not point this harness at a hosted database.
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const db = new PGlite();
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
const login = async (id, sid, extra = {}) => {
  await db.exec("reset role; set role " + (id ? "authenticated" : "anon"));
  await sql("select set_config('request.jwt.claims',$1,false)", [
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
 create role anon nologin;
 create role authenticated nologin;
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
  const add =
    "insert into nc_versions(id,rev,kind,payload) values ('same',$1,$2,repeat('a',120))";
  for (const [id, sid, other] of [
    [a, sa, b],
    [b, sb, a],
  ]) {
    await login(id, sid);
    assert.equal(await count("select * from nc_heads('')"), 0);
    await sql(add, [1, "auto"]);
    await denied(add, [1, "auto"], "23505");
    await denied(add, [3, "auto"], "23505");
    await denied(
      "insert into nc_versions(user_id,id,rev,kind,payload) values ($1,'other',1,'auto',repeat('a',120))",
      [other],
    );
    await denied("delete from nc_versions");
    await denied("update nc_versions set rev=2");
    assert.deepEqual(
      (await sql("select distinct user_id from nc_versions")).rows,
      [{ user_id: id }],
    );
  }
  await login(a, sa);
  for (let rev = 2; rev <= 12; rev++)
    await sql(add, [rev, rev % 3 === 0 ? "manual" : "auto"]);
  assert.equal(await count("select * from nc_versions where kind='auto'"), 6);
  assert.equal(await count("select * from nc_versions where kind='manual'"), 2);
  await denied(
    "insert into nc_versions(id,rev,kind,payload) values ('same',13,'auto','invalid')",
    [],
    "23514",
  );
  assert.equal(await count("select * from nc_versions"), 8);
  assert.deepEqual((await sql("select * from nc_heads('')")).rows, [
    { id: "same", rev: 12 },
  ]);
  assert.equal(await count("select * from nc_heads('same')"), 0);
  await login(b, sb);
  assert.equal(await count("select * from nc_versions"), 1);
  for (const [id, sid, flags] of [
    [c, sc],
    [a, sb],
    [a, sa, { exp: 1 }],
    [b, sb, { is_anonymous: true }],
  ]) {
    await login(id, sid, flags);
    assert.equal(await count("select * from nc_versions"), 0);
    await denied(add, [1, "auto"]);
  }
  await login(null);
  await denied("select * from nc_heads('')");
  await denied("select * from nc_versions");
  await denied(add, [1, "auto"]);
  await db.exec("reset role");
  await sql("delete from auth.sessions where id=$1", [sa]);
  await login(a, sa);
  assert.equal(await count("select * from nc_versions"), 0);
  await denied(add, [13, "auto"]);
  await db.exec("reset role");
  // Removing membership must not be blocked by a chat FK or destroy history.
  await sql("delete from nc_members where user_id=$1", [b]);
  await login(b, sb);
  assert.equal(await count("select * from nc_versions"), 0);
  await denied(add, [2, "auto"]);
  await db.exec("reset role");
  await sql("insert into nc_members values (2,$1)", [b]);
  await login(b, sb);
  assert.equal(await count("select * from nc_versions"), 1);
  // 93 large snapshots fit in the payload budget, the next one must not.
  await sql(
    "insert into nc_versions(id,rev,kind,payload) select 'large-'||i,1,'auto',repeat('a',720000) from generate_series(1,93) i",
  );
  await denied(
    "insert into nc_versions(id,rev,kind,payload) values ('overflow',1,'auto',repeat('a',720000))",
    [],
    "PT413",
  );
  assert.equal(await count("select id from nc_versions"), 94);
  console.log(
    "PASS immutable encrypted revisions, CAS, retention, invalid insert rollback, membership and RLS",
  );
} finally {
  await db.close();
}
