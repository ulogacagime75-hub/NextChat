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
export class TooMany extends Error {}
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
  if (rows.length !== 1 || rows[0].user_id !== user.id) throw new Denied();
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
