// Only a disposable local PostgreSQL 17 instance. No hosted URLs, no DROP.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { randomBytes, createHash, createHmac } from "node:crypto";
const { Client } = createRequire(import.meta.url)("pg");
export async function native() {
  const options = {
    host: "127.0.0.1",
    port: 55987,
    user: "postgres",
    password: (await readFile(process.env.NC_TMP_PG, "utf8")).trim(),
    ssl: false,
  };
  const clients = [];
  const database = "nc_test_" + randomBytes(8).toString("hex");
  async function connect(name = database) {
    const c = new Client({ ...options, database: name });
    await c.connect();
    clients.push(c);
    return c;
  }
  const init = await connect("postgres");
  await init.query("create database " + database);
  const db = await connect();
  await db.query(
    "create schema extensions; create extension pgcrypto with schema extensions",
  );
  for (const role of ["anon", "authenticated"]) {
    if (
      !(await db.query("select from pg_roles where rolname=$1", [role]))
        .rowCount
    )
      await db.query("create role " + role + " nologin");
  }
  return Object.assign(db, {
    connectPeer: connect,
    exec: (s) => db.query(s),
    close: async () => Promise.all(clients.map((c) => c.end())),
  });
}
export const sha = (s) => createHash("sha256").update(s).digest("hex");
export const storeSql = "select * from nc_store($1,$2,$3,$4,$5,$6,$7,$8,$9)";
export function sign(
  key,
  user,
  sid,
  id,
  rev,
  kind,
  payload,
  tags,
  data,
  pin = sha("pin"),
  until = Math.floor(Date.now() / 1000) + 45,
) {
  const hashes = kind === "stage" ? data.map(sha) : data;
  const mac = createHmac("sha256", key)
    .update(
      [
        "nc2",
        user,
        sid,
        until,
        pin,
        id,
        rev,
        kind,
        sha(payload),
        tags.join(","),
        hashes.join(","),
      ].join("|"),
    )
    .digest("hex");
  return [id, rev, kind, payload, tags, data, until, pin, mac];
}
