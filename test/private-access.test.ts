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
  expect(await checked.json()).toEqual({ id: uid });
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
