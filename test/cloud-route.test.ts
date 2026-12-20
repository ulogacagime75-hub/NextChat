/** @jest-environment node */
import { jest } from "@jest/globals";
import { NextRequest } from "next/server";
import { POST } from "../app/api/account/sync/route";
import { proxy } from "../proxy";
import { testHost } from "../app/account/site";
const origin = "https://" + testHost,
  owner = "00000000-0000-4000-8000-000000000001";
const head = { op: "heads", after: "" };
const user = {
  id: owner,
  email: "a@example.invalid",
  email_confirmed_at: "yes",
  is_anonymous: false,
};
const request = (
  job: object = head,
  cookie = "nc-access=fake",
  source = origin,
) =>
  new NextRequest(origin + "/api/account/sync", {
    method: "POST",
    headers: {
      origin: source,
      host: testHost,
      "content-type": "application/json",
      "x-nextchat-account": "1",
      cookie,
    },
    body: JSON.stringify({ owner, ...job }),
  });
const remote = jest.fn<typeof fetch>(),
  env = process.env,
  prev = global.fetch;
beforeEach(() => {
  process.env = {
    NODE_ENV: "test",
    NEXTCHAT_CLOUD_SYNC: "1",
    NEXTCHAT_SYNC_SIGNING_KEY: "ac".repeat(32),
    SUPABASE_URL: "https://fixture.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
    NEXTCHAT_VAULT_SECRET: "db".repeat(32),
  };
  global.fetch = remote.mockReset();
});
afterEach(() => {
  process.env = env;
  global.fetch = prev;
});
function auth(rows = [{ user_id: owner }]) {
  remote
    .mockResolvedValueOnce(Response.json(user))
    .mockResolvedValueOnce(Response.json(rows));
}
test("default, phone-only and cross-site requests denied before any I/O", async () => {
  expect((await POST(request(head, "nc-api=irrelevant"))).status).toBe(401);
  expect(
    (await POST(request(head, undefined, "https://other.invalid"))).status,
  ).toBe(403);
  for (const flags of [
    { PHONE_CHECK_ONLY_BUILD: "1" },
    { PHONE_CHECK_ONLY_BUILD: "0", NEXTCHAT_CLOUD_SYNC: "0" },
  ]) {
    Object.assign(process.env, flags);
    expect(proxy(request()).status).toBe(403);
    expect((await POST(request())).status).toBe(403);
  }
  expect(remote).not.toHaveBeenCalled();
});
test("reject malformed envelopes, arbitrary filters, store dumps and extra fields", async () => {
  for (const data of [
    { ...head, key: "not-allowed" },
    { op: "history", id: "a&limit=1" },
    { op: "read", id: "s", rev: -1 },
    { op: "write", id: "s", kind: "auto", rev: 1, payload: "abc" },
    { op: "write", id: "s", kind: "auto", rev: 1, payload: "a".repeat(720004) },
  ])
    expect((await POST(request(data))).status).toBe(400);
  expect(remote).not.toHaveBeenCalled();
});
test("reject revoked token, non-member, or cookie owner switch before reading data", async () => {
  remote.mockResolvedValueOnce(new Response("", { status: 401 }));
  auth([]);
  auth();
  const unauthenticated = await POST(request());
  expect(unauthenticated.status).toBe(401);
  expect(unauthenticated.headers.has("X-NextChat-Revoked")).toBe(false);
  const revoked = await POST(request());
  expect(revoked.status).toBe(401);
  expect(revoked.headers.get("X-NextChat-Revoked")).toBe("1");
  const changed = await POST(request({ ...head, owner: "different" }));
  expect(changed.status).toBe(403);
  expect(changed.headers.get("X-NextChat-Revoked")).toBe("1");
  expect(remote).toHaveBeenCalledTimes(5);
});
test("send user token, filter responses and preserve CAS errors without disclosing details", async () => {
  auth();
  remote.mockResolvedValueOnce(
    Response.json([{ id: "s", rev: 1, private: "never" }]),
  );
  const r = await POST(request());
  expect(await r.json()).toEqual({ rows: [{ id: "s", rev: 1 }] });
  expect(r.headers.get("cache-control")).toContain("no-store");
  expect(remote.mock.calls[2][1]?.headers).toMatchObject({
    Authorization: "Bearer fake",
  });
  auth();
  remote.mockResolvedValueOnce(
    Response.json({ private: "never" }, { status: 409 }),
  );
  const w = await POST(request({ op: "history", id: "s" }));
  expect(w.status).toBe(409);
  expect(await w.json()).toEqual({});
  auth();
  const invalid = await POST(
    request(
      {
        op: "write",
        id: "s",
        rev: 2,
        kind: "auto",
        payload: "a".repeat(120),
      },
      "nc-access=fake." +
        Buffer.from(JSON.stringify({ sub: owner, session_id: owner })).toString(
          "base64url",
        ) +
        ".fake",
    ),
  );
  expect(invalid.status).toBe(422);
  expect(await invalid.json()).toEqual({});
  expect(remote).toHaveBeenCalledTimes(8);
});
test("bounded process budget before contacting Auth", async () => {
  remote.mockImplementation(async () => new Response("", { status: 401 }));
  for (let i = 0; i < 49; i++)
    expect((await POST(request(head, "nc-access=quota"))).status).toBe(
      i === 48 ? 429 : 401,
    );
  expect(remote).toHaveBeenCalledTimes(48);
});

test("no writes when signing key is absent, a placeholder or the vault root", async () => {
  for (const bad of ["", "DISABLED", process.env.NEXTCHAT_VAULT_SECRET]) {
    process.env.NEXTCHAT_SYNC_SIGNING_KEY = bad;
    expect((await POST(request())).status).toBe(403);
  }
  expect(remote).not.toHaveBeenCalled();
});
test("reject malformed chunk identifiers, provider filters and oversized batches", async () => {
  for (const job of [
    { op: "find", id: "s", tags: ["neq.*"] },
    { op: "parts", id: "s", tags: Array(5).fill("a".repeat(64)) },
    {
      op: "stage",
      id: "s",
      pieces: [
        { tag: "a".repeat(64), payload: "a".repeat(120), user_id: owner },
      ],
    },
  ]) {
    expect((await POST(request(job))).status).toBe(400);
  }
  expect(remote).not.toHaveBeenCalled();
});
