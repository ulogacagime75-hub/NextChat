/** @jest-environment node */
import { jest } from "@jest/globals";
import { NextRequest } from "next/server";
import { proxy } from "../proxy";
import { POST } from "../app/api/account/route";
import { POST as config } from "../app/api/config/route";
import { POST as upstash } from "../app/api/upstash/[action]/[...key]/route";
import { PUT as webdav } from "../app/api/webdav/[...path]/route";
import { POST as artifacts } from "../app/api/artifacts/route";
import { testHost, trustedOrigin } from "../app/account/site";
import { createBudget } from "../app/account/limits";
import { derive, settings } from "../app/account/server";

const site = "https://" + testHost;
const env = process.env,
  oldFetch = global.fetch;
const upstream = jest.fn<typeof fetch>();
const uid = "00000000-0000-4000-8000-000000000001";
const token = "fake-only";
beforeEach(() => {
  process.env = {
    NODE_ENV: "test",
    SUPABASE_URL: "https://fixture.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
    NEXTCHAT_VAULT_SECRET: "ab".repeat(32),
  };
  global.fetch = upstream.mockReset();
});
afterEach(() => {
  process.env = env;
  global.fetch = oldFetch;
});
function send(action: string, extra = {}, headers = {}) {
  return POST(
    new NextRequest(site + "/api/account", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-nextchat-account": "1",
        origin: site,
        host: testHost,
        ...headers,
      },
      body: JSON.stringify({ action, ...extra }),
    }),
  );
}
test("removed action, oversized body, invalid origin, header and cross-site attempts stop before Auth", async () => {
  expect(
    (await send("isolation-check", { step: 0 }, { cookie: "nc-access=fake" }))
      .status,
  ).toBe(400);
  expect((await send("session", { padding: "字".repeat(3000) })).status).toBe(
    400,
  );
  for (const headers of [
    { origin: "https://other.invalid", host: "other.invalid" },
    { origin: "https://preview--" + testHost, host: "preview--" + testHost },
    { "sec-fetch-site": "cross-site" },
    { "content-type": "application/jsonp" },
    { "x-nextchat-account": "" },
  ]) {
    expect((await send("session", {}, headers)).status).toBe(403);
  }
  expect(trustedOrigin("http://localhost:3000", "localhost:3000")).toBe(true);
  process.env.CONTEXT = "deploy-preview";
  expect((await send("session")).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
test("no client-supplied identity or forged credentials can unlock a vault", async () => {
  const guest = await send(
    "session",
    { id: uid, vault: token },
    { authorization: "Bearer " + token },
  );
  expect(guest.status).toBe(401);
  expect(upstream).not.toHaveBeenCalled();
  for (const cookie of ["nc-access=invalid", "nc-refresh=invalid"]) {
    upstream.mockResolvedValueOnce(
      Response.json({ message: token }, { status: 401 }),
    );
    const r = await send("session", { id: uid }, { cookie });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({});
    expect(r.cookies.getAll().every((c) => c.maxAge === 0)).toBe(true);
  }
});
test("heartbeat rechecks Supabase identity and membership, returns no key, fails on removal", async () => {
  const user = {
    id: uid,
    email: "a@example.invalid",
    email_confirmed_at: "2026-01-01",
    is_anonymous: false,
  };
  for (const v of [user, [{ user_id: uid }], user, []])
    upstream.mockResolvedValueOnce(Response.json(v));
  const headers = { cookie: "nc-access=test" };
  const checked = await send("check", {}, headers);
  expect(await checked.json()).toEqual({
    id: uid,
    sessionTag: expect.stringMatching(/^[a-f0-9]{64}$/),
    keyTag: expect.stringMatching(/^[a-f0-9]{64}$/),
    accessExpiresAt: expect.any(Number),
  });
  expect((await send("session", {}, headers)).status).toBe(401);
  expect(upstream).toHaveBeenCalledTimes(4);
});
function ticket(expiry: number) {
  const stamp = uid + "." + expiry;
  return stamp + "." + derive(settings()!, "api:" + stamp);
}
test("config handler checks expiry and signature even without proxy", async () => {
  const make = (cookie: string) =>
    config(
      new NextRequest(site + "/api/config", {
        headers: { cookie: "nc-api=" + cookie },
      }),
    );
  expect((await make("")).status).toBe(401);
  expect((await make(ticket(Date.now() - 1000))).status).toBe(401);
  const valid = ticket(Date.now() + 10000);
  expect((await make(valid + "1")).status).toBe(401);
  const r = await make(valid);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    hideUserApiKey: true,
    disableFastLink: true,
  });
});
test("gateway URLs stay disabled for guests, forged and valid tickets on every host", async () => {
  for (const origin of [site, "https://alias.invalid"])
    for (const key of ["", "fake", ticket(Date.now() + 10000)]) {
      for (const path of [
        "/api/proxy/openai/v1/models",
        "/api/openai/v1/chat/completions",
        "/api/tencent",
        "/api/artifacts",
        "/sharegpt",
        "/api/webdav/state",
        "/api/upstash/get/key",
        "/api/cache/image",
      ]) {
        expect(
          proxy(
            new NextRequest(origin + path, {
              headers: { cookie: "nc-api=" + key },
            }),
          ).status,
        ).toBe(403);
      }
    }
  const req = new NextRequest(site + "/api/artifacts", { method: "POST" });
  expect((await artifacts(req)).status).toBe(403);
  expect(
    (
      await upstash(req, {
        params: Promise.resolve({ action: "get", key: ["test"] }),
      })
    ).status,
  ).toBe(403);
  expect(
    (await webdav(req, { params: Promise.resolve({ path: ["test"] }) })).status,
  ).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
test("email budget is separate per action and caps cardinality for each minute", () => {
  const cfg = settings()!,
    allow = createBudget();
  for (let i = 0; i < 6; i++) expect(allow(cfg, "login", "a", 10)).toBe(true);
  expect(allow(cfg, "login", "a", 11)).toBe(false);
  expect(allow(cfg, "recover", "a", 11)).toBe(true);
  expect(allow(cfg, "recover", "a", 12)).toBe(false);
  expect(allow(cfg, "login", "b", 12)).toBe(true);
  for (let i = 0; i < 52; i++)
    expect(allow(cfg, "login", String(i), 12)).toBe(true);
  expect(allow(cfg, "login", "c", 15)).toBe(false);
  expect(allow(cfg, "login", "a", 60010)).toBe(true);
});
test("throttle before another provider call and never echo provider details", async () => {
  process.env.NEXTCHAT_PASSWORD_RECOVERY = "1";
  upstream.mockResolvedValueOnce(
    Response.json({ error: token }, { status: 429 }),
  );
  const r = await send("recover", { email: "fake@example.invalid" });
  expect(r.status).toBe(429);
  expect(await r.json()).toEqual({});
  const limited = await send("recover", { email: "FAKE@example.invalid" });
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("60");
  expect(upstream).toHaveBeenCalledTimes(1);
});

test("public phone check blocks accounts and configuration even without the proxy", async () => {
  const valid = ticket(Date.now() + 10000);
  process.env.PHONE_CHECK_ONLY_BUILD = "1";
  process.env.NEXTCHAT_PASSWORD_RECOVERY = "1";
  const headers = {
    cookie: "nc-access=fixture; nc-refresh=fixture; nc-api=" + valid,
  };
  for (const action of [
    "session",
    "check",
    "login",
    "recover",
    "reset",
    "logout",
  ]) {
    const response = await send(
      action,
      { email: "phone@example.invalid" },
      headers,
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({});
    expect(response.cookies.getAll()).toHaveLength(0);
  }
  for (const path of [
    "/api/account",
    "/api/config",
    "/api/webdav/state",
    "/sharegpt",
  ]) {
    expect(proxy(new NextRequest(site + path, { headers })).status).toBe(403);
  }
  expect(
    (await config(new NextRequest(site + "/api/config", { headers }))).status,
  ).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});

test("recovery is off by default and a request cannot enable it", async () => {
  for (const action of ["recover", "reset"]) {
    const response = await send(action, {
      email: "probe@example.invalid",
      allowRecovery: true,
    });
    expect(response.status).toBe(403);
  }
  expect(upstream).not.toHaveBeenCalled();
});

test("expired access and rejected refresh never return a vault or an API ticket", async () => {
  upstream
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json({}, { status: 400 }));
  const r = await send(
    "session",
    {},
    { cookie: "nc-access=expired; nc-refresh=revoked" },
  );
  expect(r.status).toBe(401);
  expect(await r.json()).toEqual({});
  expect(r.cookies.getAll().every((c) => c.maxAge === 0)).toBe(true);
  expect(upstream).toHaveBeenCalledTimes(2);
});

test("only six normalized login attempts per instance reach the mock provider", async () => {
  upstream.mockImplementation(async () => Response.json({}, { status: 400 }));
  for (let i = 0; i < 7; i++) {
    const r = await send("login", {
      email: i % 2 ? "rate@example.invalid" : " RATE@example.invalid ",
      password: "fixture",
    });
    expect(r.status).toBe(i < 6 ? 401 : 429);
    if (i === 6) expect(r.headers.get("Retry-After")).toBe("60");
  }
  expect(upstream).toHaveBeenCalledTimes(6);
});
