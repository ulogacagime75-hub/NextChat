/** @jest-environment node */
import { jest } from "@jest/globals";
import { NextRequest } from "next/server";
import { ACCESS_CODE_PREFIX, OpenaiPath } from "../app/constant";

// All requests, identifiers and responses are fixtures. Never contact a provider.
describe("OpenAI-compatible chat forwarding", () => {
  const original = process.env;
  const realFetch = global.fetch;
  beforeEach(() => {
    jest.resetModules();
    process.env = {
      NODE_ENV: "test",
      NEXTCHAT_ACCESS_CODE: "fixture-login",
      BASE_URL: "https://mock.invalid",
      OPENAI_API_KEY: "fixture-system",
      OPENAI_ORG_ID: "fixture-org",
      HIDE_USER_API_KEY: "1",
    };
  });
  afterEach(() => {
    global.fetch = realFetch;
    process.env = original;
    jest.restoreAllMocks();
  });
  test.each([
    "text",
    "stream",
    "denied",
    "user-key",
    "upstream-error",
    "offline",
  ])("%s", async (scenario) => {
    const spies = (["debug", "info", "log", "warn", "error"] as const).map(
      (level) => jest.spyOn(console, level).mockImplementation(() => {}),
    );
    const stream = scenario === "stream";
    const status = scenario === "upstream-error" ? 429 : 200;
    const output = stream
      ? "data: fixture-response\n\ndata: [DONE]\n\n"
      : '{"text":"fixture-response"}';
    const upstream = jest.fn<typeof fetch>().mockResolvedValue(
      new Response(output, {
        status,
        headers: {
          "content-type": stream ? "text/event-stream" : "application/json",
        },
      }),
    );
    if (scenario === "offline")
      upstream.mockRejectedValue(new Error("fixture-network"));
    global.fetch = upstream;
    const { handle } = await import("../app/api/openai");
    const token =
      scenario === "user-key"
        ? "fixture-user"
        : ACCESS_CODE_PREFIX +
          (scenario === "denied" ? "fixture-denied" : "fixture-login");
    const body = JSON.stringify({
      model: "fixture-model",
      stream,
      messages: [{ role: "user", content: "fixture-private" }],
    });
    const req = new NextRequest(
      "https://app.invalid/api/openai/" + OpenaiPath.ChatPath,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body,
      },
    );
    const res = await handle(req, {
      params: { path: OpenaiPath.ChatPath.split("/") },
    });
    if (scenario === "denied" || scenario === "user-key") {
      expect(res.status).toBe(401);
      expect(upstream).not.toHaveBeenCalled();
    } else {
      expect(upstream).toHaveBeenCalledTimes(1);
      const [url, options] = upstream.mock.calls[0];
      expect(url).toBe("https://mock.invalid/" + OpenaiPath.ChatPath);
      expect(new Headers(options?.headers).get("authorization")).toBe(
        "Bearer fixture-system",
      );
      expect(await new Response(options?.body).text()).toBe(body);
      if (scenario !== "offline") {
        expect(res.status).toBe(status);
        expect(await res.text()).toBe(output);
      } else {
        expect(spies[4].mock.calls).toEqual([["[OpenAI] operation failed"]]);
      }
    }
    for (const spy of spies) {
      for (const args of spy.mock.calls) {
        expect(
          args.every(
            (arg) =>
              typeof arg === "string" &&
              !/fixture-|mock\.invalid|Bearer |chat\/completions/.test(arg),
          ),
        ).toBe(true);
      }
    }
  });
});
