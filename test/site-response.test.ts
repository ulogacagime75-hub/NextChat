import { jest } from "@jest/globals";
import { request, siteResponse } from "../app/account/account-client";
import { TemporaryFailure } from "../app/account/resume";
import { clearTrace, readTrace } from "../app/account/ui-trace";

const original = global.fetch;
const response = (status: number, mime?: string) => ({
  status,
  ok: status === 200,
  type: "basic",
  headers: new Headers(mime ? { "Content-Type": mime } : {}),
  json: jest.fn(async () => ({})),
});
afterEach(() => {
  global.fetch = original;
  clearTrace();
});

test.each([
  [401, undefined, "denied"],
  [403, "text/plain", "denied"],
  [302, undefined, "redirect"],
  [200, "Text/HTML; charset=utf-8", "html"],
  [200, "application/xhtml+xml", "html"],
  [401, "application/json; charset=utf-8", undefined],
  [403, "APPLICATION/JSON", undefined],
  [429, "text/html", undefined],
  [503, "text/html", undefined],
] as const)("status %d with %s classifies as %s", (status, mime, kind) => {
  const r = response(status, mime);
  expect(siteResponse(r as unknown as Response)?.kind).toBe(kind);
  expect(r.json).not.toHaveBeenCalled();
});

test.each(["login", "recover", "reset", "logout", "session", "check"])(
  "%s never follows the challenge or replays credentials in the transport",
  async (action) => {
    const r = { ...response(0), type: "opaqueredirect" };
    const send = jest
      .fn<typeof fetch>()
      .mockResolvedValue(r as unknown as Response);
    global.fetch = send;
    await expect(
      request(action, { sample: "not-for-traces" }),
    ).rejects.toMatchObject({ kind: "redirect" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "manual",
    });
    expect(r.json).not.toHaveBeenCalled();
    expect(readTrace()).toContain("site-redirect");
    expect(readTrace()).not.toContain("not-for-traces");
  },
);

test.each([
  [new TypeError("fixture"), "transport"],
  [new DOMException("fixture", "TimeoutError"), "timeout"],
  [new DOMException("fixture", "AbortError"), "abort"],
] as const)(
  "transient connection loss records only a category",
  async (err, code) => {
    global.fetch = jest.fn<typeof fetch>().mockRejectedValue(err);
    await expect(request("check")).rejects.toBeInstanceOf(TemporaryFailure);
    expect(readTrace()).toContain(code);
    expect(readTrace()).not.toContain("fixture");
  },
);
