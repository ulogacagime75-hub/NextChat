import {
  passwordRecoveryEnabled,
  phoneOnly,
  syncEnabled,
} from "../../account/site";
import {
  reply,
  limited,
  call,
  member,
  TooMany,
  Denied,
  type User,
  validRequest,
} from "../../account/auth-server";
import {
  allowSession,
  allowAttempt,
  readAccountBody,
} from "../../account/limits";
import { NextRequest } from "next/server";
import { settings, derive, type Config } from "../../account/server";

export const runtime = "nodejs";
type Tokens = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
};
const route = "/api/account";
const options = { httpOnly: true, secure: true, sameSite: "strict" as const };
function clear(status: number) {
  const res = reply(status);
  for (const name of ["nc-access", "nc-refresh", "nc-api"])
    res.cookies.set(name, "", {
      ...options,
      path: name === "nc-api" ? "/api" : route,
      maxAge: 0,
    });
  return res;
}
function issue(cfg: Config, user: User, unlock: boolean, tokens?: Tokens) {
  const id = user.id,
    stamp = id + "." + (Date.now() + 300000);
  const res = reply(200, {
    id,
    ...(unlock && syncEnabled() && { cloud: true }),
    ...(unlock && { email: user.email, vault: derive(cfg, "vault:v1:" + id) }),
  });
  res.cookies.set("nc-api", stamp + "." + derive(cfg, "api:" + stamp), {
    ...options,
    path: "/api",
    maxAge: 300,
  });
  if (tokens) {
    res.cookies.set("nc-access", tokens.access_token, {
      ...options,
      path: route,
      maxAge: Math.max(1, tokens.expires_in - 60),
    });
    res.cookies.set("nc-refresh", tokens.refresh_token, {
      ...options,
      path: route,
      maxAge: 60 * 60 * 24 * 7,
    });
  }
  return res;
}
export async function POST(req: NextRequest) {
  if (phoneOnly()) return reply(403);
  if (!validRequest(req)) return reply(403);
  const body = await readAccountBody(req);
  const action = body?.action;
  if (
    !["session", "check", "login", "logout", "recover", "reset"].includes(
      action,
    )
  )
    return reply(400);
  if (
    (action === "recover" || action === "reset") &&
    !passwordRecoveryEnabled()
  )
    return reply(403);
  const cfg = settings();
  const access = req.cookies.get("nc-access")?.value;
  const refresh = req.cookies.get("nc-refresh")?.value;
  if (action === "logout") {
    if (cfg) {
      try {
        const token =
          access ??
          (refresh
            ? (
                await call<Tokens>(
                  cfg,
                  "/auth/v1/token?grant_type=refresh_token",
                  "POST",
                  undefined,
                  { refresh_token: refresh },
                )
              ).access_token
            : undefined);
        if (token)
          await call(cfg, "/auth/v1/logout?scope=local", "POST", token);
      } catch {
        return clear(502);
      }
    }
    return clear(200);
  }
  if (!cfg) return reply(503, { unconfigured: true });
  try {
    if (action === "session" || action === "check") {
      if (
        (access || refresh) &&
        !allowSession(cfg, "session", access || refresh || "")
      )
        return limited();
      const unlock = action === "session";
      if (access) {
        try {
          return issue(cfg, await member(cfg, access), unlock);
        } catch (e) {
          if (!(e instanceof Denied) || !refresh) throw e;
        }
      }
      if (!refresh) return clear(401);
      const tokens = await call<Tokens>(
        cfg,
        "/auth/v1/token?grant_type=refresh_token",
        "POST",
        undefined,
        { refresh_token: refresh },
      );
      return issue(cfg, await member(cfg, tokens.access_token), unlock, tokens);
    }
    const email =
      typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body?.password;
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return reply(400);
    if (!allowAttempt(cfg, action, email)) return limited();
    if (action === "recover") {
      // Use the same response for nonexistent addresses.
      await call(cfg, "/auth/v1/recover", "POST", undefined, { email }).catch(
        (e) => {
          if (!(e instanceof Denied)) throw e;
        },
      );
      return reply(200);
    }
    if (typeof password !== "string" || !password || password.length > 1024)
      return reply(400);
    if (action === "reset") {
      if (
        password.length < 12 ||
        typeof body.otp !== "string" ||
        !/^\d{6,10}$/.test(body.otp)
      )
        return reply(400);
      const t = await call<Tokens>(cfg, "/auth/v1/verify", "POST", undefined, {
        type: "recovery",
        email,
        token: body.otp,
      });
      await member(cfg, t.access_token);
      await call(cfg, "/auth/v1/user", "PUT", t.access_token, { password });
      await call(cfg, "/auth/v1/logout?scope=global", "POST", t.access_token);
      return clear(200);
    }
    if (action !== "login") return reply(400);
    const tokens = await call<Tokens>(
      cfg,
      "/auth/v1/token?grant_type=password",
      "POST",
      undefined,
      { email, password },
    );
    const user = await member(cfg, tokens.access_token);
    return issue(cfg, user, false, tokens);
  } catch (e) {
    return e instanceof Denied
      ? clear(401)
      : e instanceof TooMany
      ? limited()
      : reply(503);
  }
}
