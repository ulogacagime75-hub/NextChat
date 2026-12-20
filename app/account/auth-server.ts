import { NextResponse } from "next/server";
import type { Config } from "./server";
import { trustedOrigin } from "./site";
export type User = {
  id: string;
  email: string;
  email_confirmed_at?: string;
  is_anonymous?: boolean;
};
export function reply(status: number, body: object = {}) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
export class Denied extends Error {}
// Only an unauthenticated access token can trigger a single credential
// renewal. A valid user who lost membership must be locked immediately.
export class AccessRejected extends Denied {}
export class TooMany extends Error {}
export function revoked(status = 401) {
  const response = reply(status);
  response.headers.set("X-NextChat-Revoked", "1");
  return response;
}
export function limited() {
  const response = reply(429);
  response.headers.set("Retry-After", "60");
  return response;
}
export async function call<T>(
  cfg: Config,
  path: string,
  method: string,
  token?: string,
  data?: object,
): Promise<T> {
  const res = await fetch(cfg.origin + path, {
    method,
    headers: {
      apikey: cfg.key,
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    if (res.status === 429) throw new TooMany();
    if (res.status === 401 && path === "/auth/v1/user" && method === "GET") {
      // Known revocation wins over a possible access-token expiry. Never
      // return provider diagnostics or include them in the thrown error.
      const body = await res.json().catch(() => null);
      if (
        [
          "session_not_found",
          "session_expired",
          "user_not_found",
          "user_banned",
        ].includes(body?.error_code ?? body?.code)
      )
        throw new Denied();
      throw new AccessRejected();
    }
    if ([400, 401, 403, 422].includes(res.status)) throw new Denied();
    throw new Error("Auth unavailable");
  }
  if (
    res.status === 204 ||
    path.startsWith("/auth/v1/logout") ||
    path === "/auth/v1/recover" ||
    method === "PUT"
  )
    return undefined as T;
  return await res.json();
}
export async function member(cfg: Config, access: string) {
  const user = await call<User>(cfg, "/auth/v1/user", "GET", access);
  if (
    !user ||
    typeof user.id !== "string" ||
    typeof user.email !== "string" ||
    !user.email_confirmed_at ||
    !user.email ||
    user.is_anonymous !== false ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(user.id)
  )
    throw new Denied();
  const rows = await call<{ user_id: string }[]>(
    cfg,
    "/rest/v1/nc_members?select=user_id&user_id=eq." + user.id,
    "GET",
    access,
  );
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.user_id !== user.id)
    throw new Denied();
  return user;
}
export function validRequest(req: Request) {
  const origin = req.headers.get("origin");
  if (
    !origin ||
    !trustedOrigin(origin, req.headers.get("host")) ||
    req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json" ||
    req.headers.get("x-nextchat-account") !== "1" ||
    (req.headers.has("sec-fetch-site") &&
      req.headers.get("sec-fetch-site") !== "same-origin")
  )
    return false;
  return true;
}
