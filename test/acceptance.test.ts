/** @jest-environment node */
import { jest } from "@jest/globals";
import { NextRequest } from "next/server";
import { POST } from "../app/api/account/route";
import { proxy } from "../proxy";
import { testHost } from "../app/account/site";
const a = "00000000-0000-4000-8000-000000000001",
  b = "00000000-0000-4000-8000-000000000002";
const original = process.env;
const origFetch = global.fetch;
let receipt = "";
const rows = new Map<
  string,
  { user_id: string; id: string; messages: unknown }
>();
const seen: string[] = [];
const denied = () => Response.json({ code: "42501" }, { status: 403 });
const remote = jest.fn<typeof fetch>();
async function send(
  account: string,
  step: number | string,
  host = testHost,
  action = "isolation-check",
) {
  const origin = "https://" + host;
  return POST(
    new NextRequest(origin + "/api/account", {
      method: "POST",
      headers: {
        host,
        origin,
        "content-type": "application/json",
        "x-nextchat-account": "1",
        cookie:
          (account ? "nc-access=fixture-" + account + "; " : "") +
          "nc-acceptance=" +
          receipt,
      },
      body: JSON.stringify({ action, step, user_id: b, id: "untrusted" }),
    }),
  );
}
beforeEach(() => {
  receipt = "";
  rows.clear();
  seen.length = 0;
  process.env = {
    NODE_ENV: "test",
    SUPABASE_URL: "https://fixture.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
    NEXTCHAT_VAULT_SECRET: "ab".repeat(32),
  };
  global.fetch = remote.mockReset().mockImplementation(async (req, init) => {
    const u = new URL(String(req)),
      headers = new Headers(init?.headers),
      method = init?.method;
    expect(u.origin).toBe("https://fixture.supabase.co");
    expect(init?.redirect).toBe("error");
    expect(headers.get("apikey")).toBe(process.env.SUPABASE_PUBLISHABLE_KEY);
    const auth = headers.get("authorization");
    if (!auth) return denied();
    const me =
      auth === "Bearer fixture-a" ? a : auth === "Bearer fixture-b" ? b : "";
    expect(me).toBeTruthy();
    if (u.pathname === "/auth/v1/user")
      return Response.json({
        id: me,
        email: "sample@example.invalid",
        email_confirmed_at: "yes",
        is_anonymous: false,
      });
    if (u.pathname === "/rest/v1/nc_members") {
      if (method === "GET") return Response.json([{ user_id: me }]);
      expect(u.search).toBe("?slot=eq.0");
      return denied();
    }
    expect(u.pathname).toBe("/rest/v1/nc_sessions");
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const id = body.id ?? u.searchParams.get("id")?.slice(3);
    expect(id).toMatch(/^nc-check-[\da-f-]{36}(-negative)?$/);
    if (body.user_id) {
      expect(body.user_id).not.toBe(me);
      seen.push(me + method + "-spoof");
      return denied();
    }
    if (method === "POST") {
      rows.set(me, { id, user_id: me, messages: body.messages });
    } else if (
      u.searchParams.get("user_id") &&
      u.searchParams.get("user_id") !== "eq." + me
    ) {
      const other = me === a ? b : a;
      expect(u.searchParams.get("user_id")).toBe("eq." + other);
      expect(rows.get(other)?.id).toBe(id);
      seen.push(me + method + "-peer");
      return Response.json([]);
    }
    const row = rows.get(me);
    if (!row) return Response.json([]);
    expect(row.id).toBe(id);
    if (method === "PATCH") row.messages = body.messages;
    if (method === "DELETE") rows.delete(me);
    return Response.json([row]);
  });
});
afterEach(() => {
  global.fetch = origFetch;
  process.env = original;
});
test("exact host, authentication, and an intact receipt are required", async () => {
  expect((await send("", "status")).status).toBe(401);
  expect((await send("a", "status", "another.invalid")).status).toBe(403);
  expect((await send("a", 0, "preview--" + testHost, "session")).status).toBe(
    403,
  );
  expect(remote).not.toHaveBeenCalled();
  expect((await send("a", 0)).status).toBe(409);
  receipt = "a".repeat(100);
  expect((await send("a", 0)).status).toBe(409);
  expect(rows.size).toBe(0);
});
test("API heartbeat omits vault, test host blocks upstream AI", async () => {
  const check = await send("a", 0, testHost, "check");
  expect(await check.json()).toEqual({ id: a });
  const token = check.cookies.get("nc-api")!.value;
  const call = (path: string) =>
    proxy(
      new NextRequest("https://" + testHost + path, {
        headers: { host: testHost, cookie: "nc-api=" + token },
      }),
    );
  expect(call("/api/config").status).toBe(200);
  expect(call("/api/proxy/openai/v1/models").status).toBe(403);
  expect(call("/sharegpt").status).toBe(403);
});
test("two distinct authenticated sessions, same fixture ID, negative checks both ways and cleanup", async () => {
  const status = await send("a", "status");
  receipt = status.cookies.get("nc-acceptance")!.value;
  expect((await send("b", 0)).status).toBe(409);
  for (const [i, account] of ["a", "b", "a", "b"].entries()) {
    const res = await send(account, i);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, stage: i + 1 });
    const c = res.cookies.get("nc-acceptance")!;
    expect(c).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/api/account",
    });
    receipt = c.value;
    expect(receipt).not.toContain("fixture");
    if (i === 1) expect(rows.size).toBe(2);
    if (i !== 3) expect((await send(account, i + 1)).status).toBe(409);
  }
  expect(receipt).toBe("");
  expect(rows.size).toBe(0);
  for (const user of [a, b])
    for (const op of [
      "GET-peer",
      "PATCH-peer",
      "DELETE-peer",
      "POST-spoof",
      "PATCH-spoof",
    ])
      expect(seen).toContain(user + op);
});
