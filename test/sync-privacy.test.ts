/** @jest-environment node */
import { jest } from "@jest/globals";
import type { NextRequest } from "next/server";
import { STORAGE_KEY, internalAllowedWebDavEndpoints } from "../app/constant";
// Exercise the legacy transports in isolation, with no real network or secrets.
// The production guard is tested independently in private-access.test.ts.
jest.unstable_mockModule("@/app/account/gateways", () => ({
  externalServicesEnabled: () => true,
  unavailable: () => {
    throw Error("unexpected");
  },
}));

describe("private sync diagnostics", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each(["Upstash", "WebDAV"])(
    "%s logs only an operation and status on failure",
    async (provider) => {
      const { POST } = await import(
        "../app/api/upstash/[action]/[...key]/route"
      );
      const { PUT } = await import("../app/api/webdav/[...path]/route");
      const originalFetch = global.fetch;
      const upstream = new Response("fixture-body", {
        status: 503,
        statusText: "fixture-status",
      });
      const mockFetch = jest.fn<typeof fetch>().mockResolvedValue(upstream);
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      const quiet = (["log", "error", "info", "debug"] as const).map((level) =>
        jest.spyOn(console, level).mockImplementation(() => {}),
      );
      const isUpstash = provider === "Upstash";
      const endpoint = isUpstash
        ? "https://fixture.upstash.io"
        : internalAllowedWebDavEndpoints[0];
      const request = new Request(
        "https://fixture.invalid/?endpoint=" + encodeURIComponent(endpoint),
        {
          method: isUpstash ? "POST" : "PUT",
          headers: { authorization: "Bearer fixture-header" },
          body: "fixture-message",
        },
      ) as NextRequest;
      global.fetch = mockFetch;
      try {
        const result = isUpstash
          ? await POST(request, {
              params: Promise.resolve({ action: "set", key: ["fixture-key"] }),
            })
          : await PUT(request, {
              params: Promise.resolve({ path: [STORAGE_KEY, "backup.json"] }),
            });
        expect(result).toBe(upstream);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFetch.mock.calls[0][1]?.headers).toEqual({
          authorization: "Bearer fixture-header",
        });
        expect(warn.mock.calls).toEqual([
          ["[" + provider + "] upstream request failed", 503],
        ]);
        for (const spy of quiet) expect(spy.mock.calls.length).toBe(0);
      } finally {
        global.fetch = originalFetch;
      }
    },
  );
});
