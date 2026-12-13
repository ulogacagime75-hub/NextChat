// Local PostgreSQL 17. No Supabase account or remote connection.
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const db = new PGlite();
const [a, b, c] = [1, 2, 3].map(
  (i) => "00000000-0000-4000-8000-00000000000" + i,
);
const sql = (s, p = []) => db.query(s, p);
const deny = async (s, p = [], code = "42501") =>
  assert.rejects(sql(s, p), (e) => e.code === code);
async function login(id, anonymous = false) {
  await db.exec("reset role; set role " + (id ? "authenticated" : "anon"));
  await sql("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: id, is_anonymous: anonymous }),
  ]);
}
try {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users(id uuid primary key);
    create function auth.jwt() returns jsonb stable language sql as $$select current_setting('request.jwt.claims',true)::jsonb$$;
    create function auth.uid() returns uuid stable language sql as $$select (auth.jwt()->>'sub')::uuid$$;
  `);
  await db.exec(
    await readFile(
      new URL("../migrations/202612130001_private_chat.sql", import.meta.url),
      "utf8",
    ),
  );
  await sql("insert into auth.users values ($1),($2),($3)", [a, b, c]);
  await sql("insert into nc_members values (1,$1),(2,$2)", [a, b]);
  await deny("insert into nc_members values (3,$1)", [c], "23514");
  const insert =
    "insert into nc_sessions(user_id,id,topic) values ($1,'other','test')";
  for (const id of [a, b]) {
    await login(id);
    assert.deepEqual((await sql("select user_id from nc_members")).rows, [
      { user_id: id },
    ]);
    await sql(
      "insert into nc_sessions(id,topic,messages) values ('same','mine',$1)",
      [
        JSON.stringify([
          { id: "m", role: "user", content: "synthetic", date: "today" },
        ]),
      ],
    );
  }
  for (const [owner, other] of [
    [a, b],
    [b, a],
  ]) {
    await login(owner);
    assert.deepEqual((await sql("select user_id from nc_sessions")).rows, [
      { user_id: owner },
    ]);
    await deny(insert, [other]);
    for (const op of [
      "update nc_sessions set topic='changed'",
      "delete from nc_sessions",
    ]) {
      assert.equal(
        (await sql(op + " where user_id=$1 returning id", [other])).rows.length,
        0,
      );
    }
    await deny("update nc_sessions set user_id=$1", [other]);
    await deny("update nc_members set slot=1");
    await deny(
      "update nc_sessions set messages=$1",
      [
        JSON.stringify([
          {
            id: "x",
            role: "user",
            content: "ok",
            date: "d",
            apiKey: "fixture",
          },
        ]),
      ],
      "23514",
    );
    assert.equal(
      (await sql("update nc_sessions set topic='own' returning id")).rows
        .length,
      1,
    );
  }
  for (const [id, anonymous] of [
    [c, false],
    [a, true],
  ]) {
    await login(id, anonymous);
    for (const op of [
      "select id from nc_sessions",
      "update nc_sessions set topic='no' returning id",
      "delete from nc_sessions returning id",
    ]) {
      assert.equal((await sql(op)).rows.length, 0);
    }
    await deny(insert, [id]);
  }
  await login(null);
  for (const s of [
    "select * from nc_sessions",
    "delete from nc_sessions",
    "update nc_sessions set topic='no'",
    "insert into nc_sessions(id,topic) values ('no','no')",
  ])
    await deny(s);
  for (const id of [a, b]) {
    await login(id);
    assert.deepEqual(
      (await sql("delete from nc_sessions returning user_id")).rows,
      [{ user_id: id }],
    );
  }
  console.log(
    "PASS PostgreSQL RLS: A/B own CRUD, bidirectional cross-account denials, third/anonymous/guest denials, membership & schema",
  );
} finally {
  await db.close();
}
