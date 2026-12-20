/** @jest-environment node */
import { jest } from "@jest/globals";
import { NextRequest } from "next/server";
import { POST } from "../app/api/account/route";
import { proxy } from "../proxy";
import { chatForCloud } from "../app/account/scope";
import type { ChatSession } from "../app/store/chat";

const origin = "https://nextchat-cloud-sync-9jjw.netlify.app";
const a = "00000000-0000-4000-8000-000000000001";
const b = "00000000-0000-4000-8000-000000000002";
const user = (id: string) => ({
  id,
  email: id.slice(-1) + "@example.invalid",
  email_confirmed_at: "2026-01-01",
  is_anonymous: false,
});
const tokens = {
  access_token: "test-access",
  refresh_token: "test-refresh",
  expires_in: 3600,
};
const credentials = { email: "1@example.invalid", password: "synthetic-only" };
function post(action: string, fields = {}, cookies = "", source = origin) {
  return POST(
    new NextRequest(origin + "/api/account", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: source,
        host: new URL(origin).host,
        "x-nextchat-account": "1",
        cookie: cookies,
      },
      body: JSON.stringify({ action, ...fields }),
    }),
  );
}

describe("private accounts", () => {
  const original = process.env,
    oldFetch = global.fetch;
  const remote = jest.fn<typeof fetch>();
  const respond = (...values: unknown[]) =>
    values.forEach((value) =>
      remote.mockResolvedValueOnce(Response.json(value)),
    );
  beforeEach(() => {
    process.env = {
      NODE_ENV: "test",
      SUPABASE_URL: "https://fixture.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fixture",
      NEXTCHAT_VAULT_SECRET: "ab".repeat(32),
    };
    global.fetch = remote.mockReset();
  });
  afterEach(() => {
    global.fetch = oldFetch;
    process.env = original;
  });
  test("missing configuration, untrusted origin, public signup and guest sessions fail closed", async () => {
    expect(
      (await post("login", credentials, "", "https://evil.invalid")).status,
    ).toBe(403);
    expect((await post("signup", credentials)).status).toBe(400);
    expect((await post("session")).status).toBe(401);
    delete process.env.NEXTCHAT_VAULT_SECRET;
    expect((await post("login", credentials)).status).toBe(503);
    expect(remote).not.toHaveBeenCalled();
    expect(proxy(new NextRequest(origin + "/api/config")).status).toBe(401);
  });
  test("authenticated member uses HttpOnly cookies, not client-supplied identity", async () => {
    respond(tokens, user(a), [{ user_id: a }]);
    const res = await post("login", { ...credentials, id: b });
    const data = await res.json();
    expect(data.id).toBe(a);
    expect(JSON.stringify(data)).not.toContain("test-access");
    expect(res.headers.get("cache-control")).toContain("no-store");
    for (const name of ["nc-access", "nc-refresh", "nc-api"])
      expect(res.cookies.get(name)).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: "strict",
      });
    const ticket = res.cookies.get("nc-api")!.value;
    function check(t: string) {
      return proxy(
        new NextRequest(origin + "/api/config", {
          headers: { cookie: "nc-api=" + t },
        }),
      );
    }
    expect(check(ticket).status).toBe(200);
    expect(check(ticket.replace(a, b)).status).toBe(401);
    expect(remote.mock.calls[2][0]).toContain("user_id=eq." + a);
    expect(remote.mock.calls[2][1]?.body).toBeUndefined();
  });
  test.each([{ rows: [] }, { rows: [{ user_id: b }] }])(
    "denies missing or mismatched membership %#",
    async ({ rows }) => {
      respond(tokens, user(a), rows);
      expect((await post("login", credentials)).status).toBe(401);
    },
  );
  test("anonymous and unconfirmed users are denied", async () => {
    for (const overrides of [
      { is_anonymous: true },
      { email_confirmed_at: null },
    ]) {
      respond(tokens, { ...user(a), ...overrides });
      expect((await post("login", credentials)).status).toBe(401);
    }
  });
  test("refresh rotates tokens, each identity gets a stable distinct encryption key", async () => {
    respond(
      tokens,
      user(a),
      [{ user_id: a }],
      user(a),
      [{ user_id: a }],
      user(b),
      [{ user_id: b }],
    );
    const refreshed = await post("session", {}, "nc-refresh=old");
    expect(refreshed.cookies.get("nc-refresh")).toMatchObject({
      value: expect.stringMatching(/^nc1~/),
      maxAge: 30 * 24 * 60 * 60,
    });
    expect(refreshed.headers.get("set-cookie")).not.toContain("test-refresh");
    const first = await refreshed.json();
    const restored = await (await post("session", {}, "nc-access=a")).json();
    const other = await (await post("session", {}, "nc-access=b")).json();
    expect(first.vault).toHaveLength(64);
    expect(first.vault).toBe(restored.vault);
    expect(first.vault).not.toBe(other.vault);
  });
  test("logout clears cookies even if upstream is unavailable", async () => {
    remote.mockRejectedValueOnce(Error("fixture-network"));
    const res = await post("logout", {}, "nc-access=test");
    expect(res.status).toBe(502);
    for (const c of res.cookies.getAll()) expect(c.maxAge).toBe(0);
  });
  test("recovery verifies OTP and membership before updating the password", async () => {
    process.env.NEXTCHAT_PASSWORD_RECOVERY = "1";
    respond({}, tokens, user(a), [{ user_id: a }], {}, {});
    expect((await post("recover", { email: credentials.email })).status).toBe(
      200,
    );
    const res = await post("reset", { ...credentials, otp: "123456" });
    expect(res.status).toBe(200);
    expect(
      remote.mock.calls.map(([url, init]) => [
        new URL(String(url)).pathname,
        init?.method,
      ]),
    ).toEqual([
      ["/auth/v1/recover", "POST"],
      ["/auth/v1/verify", "POST"],
      ["/auth/v1/user", "GET"],
      ["/rest/v1/nc_members", "GET"],
      ["/auth/v1/user", "PUT"],
      ["/auth/v1/logout", "POST"],
    ]);
  });
  test("no password update for a non-member", async () => {
    process.env.NEXTCHAT_PASSWORD_RECOVERY = "1";
    respond(tokens, user(b), []);
    expect(
      (await post("reset", { ...credentials, otp: "123456" })).status,
    ).toBe(401);
    expect(remote.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(
      false,
    );
  });
});
test("cloud projection never spreads stores, masks or message metadata", () => {
  const confidential = "private-fixture";
  const msg = {
    id: "m",
    role: "user",
    content: [
      { type: "text", text: "hello" },
      { type: "image_url", image_url: { url: confidential } },
    ],
    date: "today",
    tools: [confidential],
    apiKey: confidential,
  };
  const session = {
    id: "s",
    topic: "topic",
    mask: { context: confidential },
    accessCode: confidential,
    config: { apiKey: confidential },
    messages: [
      msg,
      { ...msg, role: "system" },
      { ...msg, streaming: true },
      { ...msg, isError: true },
    ],
  } as unknown as ChatSession;
  expect(chatForCloud(session)).toEqual({
    id: "s",
    topic: "topic",
    messages: [{ id: "m", role: "user", content: "hello", date: "today" }],
  });
});
