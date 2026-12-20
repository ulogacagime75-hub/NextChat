/** @jest-environment node */
import { jest } from "@jest/globals";
import { NextRequest } from "next/server";
import { POST } from "../app/api/account/route";
import { POST as sync } from "../app/api/account/sync/route";
import { testHost } from "../app/account/site";

const origin = "https://" + testHost;
const env = process.env;
const originalFetch = global.fetch;
const remote = jest.fn<typeof fetch>();
const day = 86_400_000;
const start = Date.UTC(2026, 11, 20);
const owner = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const sid = "00000000-0000-4000-8000-000000000003";
const newLogin = "00000000-0000-4000-8000-000000000004";
const tokens = (index = 1, sub = owner, session_id = sid) => ({
  access_token:
    "fixture." +
    Buffer.from(JSON.stringify({ sub, session_id, nonce: index })).toString(
      "base64url",
    ) +
    ".fixture",
  refresh_token: "fixture-refresh-" + index,
  expires_in: 3600,
});
const cookie = (r: Awaited<ReturnType<typeof POST>>) =>
  r.cookies
    .getAll()
    .map(({ name, value }) => name + "=" + value)
    .join("; ");
function request(
  body: object,
  cookies = "",
  url = origin,
  path = "/api/account",
) {
  return new NextRequest(url + path, {
    method: "POST",
    headers: {
      origin: url,
      host: new URL(url).host,
      "x-nextchat-account": "1",
      "content-type": "application/json",
      cookie: cookies,
    },
    body: JSON.stringify(body),
  });
}
function post(action: string, cookies = "", extra = {}, url = origin) {
  return POST(request({ action, ...extra }, cookies, url));
}
function cloud(cookies: string) {
  return sync(
    request(
      { owner, op: "heads", after: "" },
      cookies,
      origin,
      "/api/account/sync",
    ),
  );
}
function respond(...items: unknown[]) {
  for (const v of items) remote.mockResolvedValueOnce(Response.json(v));
}
const user = (id = owner) => ({
  id,
  email: "demo@example.invalid",
  email_confirmed_at: "yes",
  is_anonymous: false,
});
function authorize(id = owner) {
  respond(user(id), [{ user_id: id }]);
}
let serial = 0;
async function login(session = sid) {
  respond(tokens(1, owner, session));
  authorize();
  const r = await post("login", "", {
    email: "demo" + ++serial + "@example.invalid",
    password: "fixture-password",
  });
  expect(r.status).toBe(200);
  remote.mockClear();
  return r;
}
beforeEach(() => {
  jest.useFakeTimers({ now: start });
  process.env = {
    NODE_ENV: "test",
    SUPABASE_URL: "https://fixture.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
    NEXTCHAT_VAULT_SECRET: "fe".repeat(32),
    NEXTCHAT_SYNC_SIGNING_KEY: "ef".repeat(32),
    NEXTCHAT_CLOUD_SYNC: "1",
  };
  global.fetch = remote.mockReset();
});
afterEach(() => {
  jest.useRealTimers();
  global.fetch = originalFetch;
  process.env = env;
});
test("opaque cookies, scoped flags, heartbeat continuity and encrypted sync use", async () => {
  const r = await login();
  const data = await r.json();
  expect(data).toEqual({
    id: owner,
    sessionTag: expect.stringMatching(/^[a-f0-9]{64}$/),
    keyTag: expect.stringMatching(/^[a-f0-9]{64}$/),
    accessExpiresAt: start + 3540000,
  });
  const jar = cookie(r);
  expect(jar).not.toContain(tokens().refresh_token);
  expect(jar).not.toContain(tokens().access_token);
  expect(jar).not.toContain("fixture-password");
  for (const name of ["nc-access", "nc-refresh"]) {
    expect(r.cookies.get(name)).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/api/account",
      value: expect.stringMatching(/^nc1~/),
      maxAge: name === "nc-refresh" ? 30 * 86400 : 3540,
    });
  }
  jest.setSystemTime(start + 120000);
  authorize();
  const check = await post("check", jar, { sessionTag: data.sessionTag });
  expect(await check.json()).toEqual(data);
  expect(check.cookies.get("nc-access")?.maxAge).toBe(3420);
  expect(check.cookies.get("nc-refresh")?.maxAge).toBe(30 * 86400);
  expect(cookie(check)).not.toEqual(jar);
  expect(remote.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: "Bearer " + tokens().access_token,
  });
  authorize();
  respond([]);
  expect((await cloud(cookie(check))).status).toBe(200);
  expect(remote.mock.calls[4][1]?.headers).toMatchObject({
    Authorization: "Bearer " + tokens().access_token,
  });
});
test("a live session rolls across day 30, expired encrypted cookies cannot be extended locally", async () => {
  const loginRes = await login();
  const first = await loginRes.json();
  jest.setSystemTime(start + 29 * day);
  respond(tokens(2));
  authorize();
  const second = await post("session", cookie(loginRes));
  expect(await second.json()).toMatchObject({
    id: owner,
    sessionTag: first.sessionTag,
    keyTag: first.keyTag,
    vault: expect.stringMatching(/^[a-f0-9]{64}$/),
    cloud: true,
  });
  expect(remote.mock.calls[0][1]?.body).toBe(
    JSON.stringify({ refresh_token: tokens().refresh_token }),
  );
  jest.setSystemTime(start + 31 * day);
  const stale = await post("session", cookie(loginRes));
  expect(stale.status).toBe(401);
  expect(remote).toHaveBeenCalledTimes(3);
  respond(tokens(3));
  authorize();
  expect((await post("check", cookie(second))).status).toBe(200);
  expect(remote.mock.calls[3][1]?.body).toBe(
    JSON.stringify({ refresh_token: tokens(2).refresh_token }),
  );
  expect(remote).toHaveBeenCalledTimes(6);
});
test("near expiry refreshes once; a subsequent check verifies the new pair without another rotation", async () => {
  const r = await login();
  const { sessionTag } = await r.json();
  jest.setSystemTime(start + 3510000);
  respond(tokens(2));
  authorize();
  const renewed = await post("check", cookie(r), { sessionTag });
  expect(renewed.status).toBe(200);
  expect(await renewed.json()).toMatchObject({
    sessionTag,
    accessExpiresAt: start + 7050000,
  });
  authorize();
  expect((await post("check", cookie(renewed), { sessionTag })).status).toBe(
    200,
  );
  expect(
    remote.mock.calls.filter(([url]) =>
      String(url).includes("grant_type=refresh_token"),
    ),
  ).toHaveLength(1);
});
test("legacy active pairs migrate once after membership and the rotated identity both verify", async () => {
  authorize();
  respond(tokens(2));
  authorize();
  const r = await post(
    "session",
    "nc-access=" + tokens().access_token + "; nc-refresh=legacy",
  );
  expect(r.status).toBe(200);
  expect(remote).toHaveBeenCalledTimes(5);
  expect(remote.mock.calls[2][1]?.body).toBe(
    JSON.stringify({ refresh_token: "legacy" }),
  );
  expect(cookie(r)).not.toContain("legacy");
  expect(cookie(r)).not.toContain(tokens(2).refresh_token);
  expect(r.cookies.get("nc-refresh")?.maxAge).toBe(2592000);
});
test("wrong key, tampering, swapped purpose, pair mix, and origin changes cannot open a vault", async () => {
  const first = await login();
  const second = await login(newLogin);
  const refresh = first.cookies.get("nc-refresh")!.value;
  const access = first.cookies.get("nc-access")!.value;
  const otherRefresh = second.cookies.get("nc-refresh")!.value;
  const tampered =
    refresh.slice(0, 10) +
    (refresh[10] === "A" ? "B" : "A") +
    refresh.slice(11);
  for (const jar of [
    "nc-refresh=" + tampered,
    "nc-refresh=" + access,
    "nc-access=" + refresh,
    "nc-access=" + access + "; nc-refresh=" + otherRefresh,
    "nc-access=" + access + "; nc-refresh=plain",
  ]) {
    const r = await post("session", jar);
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({});
    expect(r.cookies.getAll().every((c) => c.maxAge === 0)).toBe(true);
  }
  const bad = await cloud("nc-access=" + tampered);
  expect(bad.headers.get("X-NextChat-Revoked")).toBe("1");
  expect(
    (await post("session", cookie(first), {}, "http://localhost:3000")).status,
  ).toBe(401);
  process.env.NEXTCHAT_VAULT_SECRET = "ab".repeat(32);
  expect((await post("session", cookie(first))).status).toBe(401);
  expect(remote).not.toHaveBeenCalled();
});
test.each([
  [owner, newLogin],
  [other, sid],
])(
  "rotation cannot change member or underlying session %#",
  async (id, session) => {
    const r = await login();
    jest.setSystemTime(start + 2 * day);
    respond(tokens(2, id, session));
    authorize(id);
    const next = await post("session", cookie(r));
    expect(next.status).toBe(401);
    expect(await next.json()).toEqual({});
    expect(remote).toHaveBeenCalledTimes(3);
  },
);
test("membership loss does not trigger refresh even with a live refresh cookie", async () => {
  const r = await login();
  respond(user(), []);
  const denied = await post("check", cookie(r));
  expect(denied.status).toBe(401);
  expect(remote).toHaveBeenCalledTimes(2);
  expect(denied.cookies.getAll().every((c) => c.maxAge === 0)).toBe(true);
});
test("explicitly invalid sessions skip renewal and notify the sync client to lock", async () => {
  const r = await login();
  const invalid = () =>
    Response.json(
      { error_code: "session_not_found", msg: "sensitive" },
      { status: 401 },
    );
  remote.mockResolvedValueOnce(invalid()).mockResolvedValueOnce(invalid());
  const denied = await post("check", cookie(r));
  expect(denied.status).toBe(401);
  expect(await denied.json()).toEqual({});
  const refused = await cloud(cookie(r));
  expect(refused.headers.get("X-NextChat-Revoked")).toBe("1");
  expect(remote).toHaveBeenCalledTimes(2);
});
test("an ordinary expired access token permits one verified refresh", async () => {
  const r = await login();
  remote.mockResolvedValueOnce(new Response("", { status: 401 }));
  respond(tokens(2));
  authorize();
  const renewed = await post("check", cookie(r));
  expect(renewed.status).toBe(200);
  expect((await renewed.json()).sessionTag).toBe((await r.json()).sessionTag);
  expect(remote).toHaveBeenCalledTimes(4);
  expect(remote.mock.calls[1][1]?.body).toBe(
    JSON.stringify({ refresh_token: tokens().refresh_token }),
  );
});
test.each([429, 503])(
  "temporary provider status %i neither rotates nor clears credentials",
  async (status) => {
    const r = await login();
    remote.mockResolvedValueOnce(new Response("", { status }));
    const paused = await post("check", cookie(r));
    expect(paused.status).toBe(status);
    expect(paused.cookies.getAll()).toHaveLength(0);
    expect(remote).toHaveBeenCalledTimes(1);
  },
);
test("stale check/logout cannot mutate another login for the same owner", async () => {
  const a = await login();
  const b = await login(newLogin);
  const first = await a.json(),
    last = await b.json();
  expect(first.sessionTag).not.toBe(last.sessionTag);
  for (const action of ["check", "logout"]) {
    const old = await post(action, cookie(b), { sessionTag: first.sessionTag });
    expect(old.status).toBe(409);
    expect(old.cookies.getAll()).toHaveLength(0);
  }
  expect(remote).not.toHaveBeenCalled();
  respond({});
  const logout = await post("logout", cookie(b), {
    sessionTag: last.sessionTag,
  });
  expect(logout.status).toBe(200);
  expect(logout.cookies.getAll().every((c) => c.maxAge === 0)).toBe(true);
  expect(remote.mock.calls[0][1]?.headers).toMatchObject({
    Authorization: "Bearer " + tokens(1, owner, newLogin).access_token,
  });
});
