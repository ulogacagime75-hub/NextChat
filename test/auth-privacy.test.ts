/** @jest-environment node */
import { jest } from "@jest/globals";
import type { NextRequest } from "next/server";
import { ACCESS_CODE_PREFIX, ModelProvider } from "../app/constant";

// Use the real parser and config with a synthetic environment. No network calls.
describe("access checks and private logs", () => {
  const original = process.env;
  beforeEach(() => {
    jest.resetModules();
    process.env = {
      NODE_ENV: "test",
      NEXTCHAT_ACCESS_CODE: "fixture-pass",
      OPENAI_API_KEY: "fixture-system",
    };
  });
  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });

  const code = ACCESS_CODE_PREFIX + "fixture-pass";
  test.each([
    ["missing access code", "", false, "empty access code", ""],
    [
      "invalid access code",
      ACCESS_CODE_PREFIX + "fixture-wrong",
      false,
      "wrong access code",
      "",
    ],
    ["valid access code", code, true, "", "fixture-system"],
    ["user key allowed", "fixture-user", false, "", "fixture-user"],
    [
      "user key forbidden",
      "fixture-user",
      true,
      "you are not allowed to access with your own api key",
      "",
    ],
  ] as const)("%s", async (_, token, hide, reason, expected) => {
    if (hide) process.env.HIDE_USER_API_KEY = "1";
    const spies = (["log", "debug", "info", "warn", "error"] as const).map(
      (level) => jest.spyOn(console, level).mockImplementation(() => {}),
    );
    const { auth } = await import("../app/api/auth");
    const headers = new Headers();
    if (token) headers.set("Authorization", "Bearer " + token);
    const before = headers.get("Authorization");
    const req = {
      headers,
      nextUrl: new URL("https://fixture.invalid/"),
    } as NextRequest;
    const result = auth(req, ModelProvider.GPT);
    expect(result).toEqual(
      reason ? { error: true, msg: reason } : { error: false },
    );
    expect(headers.get("Authorization")).toBe(
      expected ? "Bearer " + expected : before,
    );
    for (const spy of spies) expect(spy.mock.calls.length).toBe(0);
  });
});
