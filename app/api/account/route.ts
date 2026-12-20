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
  AccessRejected,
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

import {
  credential,
  refreshLifetime,
  sealCredential,
  verifiedBinding,
  type SessionBinding,
} from "../../account/session-server";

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
function issue(
  cfg: Config,
  origin: string,
  user: User,
  unlock: boolean,
  binding: SessionBinding,
  access: string,
  accessExpiresAt: number,
  refresh?: string,
) {
  const id = user.id,
    stamp = id + "." + (Date.now() + 300000);
  const res = reply(200, {
    id,
    sessionTag: binding.sessionTag,
    keyTag: derive(cfg, "key-tag:v1:" + id),
    accessExpiresAt,
    ...(unlock && syncEnabled() && { cloud: true }),
    ...(unlock && { email: user.email, vault: derive(cfg, "vault:v1:" + id) }),
  });
  res.cookies.set("nc-api", stamp + "." + derive(cfg, "api:" + stamp), {
    ...options,
    path: "/api",
    maxAge: 300,
  });
  res.cookies.set(
    "nc-access",
    sealCredential(cfg, origin, "nc-access", access, accessExpiresAt, binding),
    {
      ...options,
      path: route,
      maxAge: Math.max(1, Math.floor((accessExpiresAt - Date.now()) / 1000)),
    },
  );
  // Re-wrap only a verified login's own refresh token. Local activity and
  // offline time never renew it. No access token gets a sliding expiry.
  if (refresh)
    res.cookies.set(
      "nc-refresh",
      sealCredential(
        cfg,
        origin,
        "nc-refresh",
        refresh,
        Date.now() + refreshLifetime * 1000,
        binding,
      ),
      { ...options, path: route, maxAge: refreshLifetime },
    );
  return res;
}

async function issueRotated(
  cfg: Config,
  origin: string,
  unlock: boolean,
  tokens: Tokens,
  previous?: SessionBinding,
) {
  if (
    !tokens ||
    typeof tokens.access_token !== "string" ||
    !tokens.access_token ||
    typeof tokens.refresh_token !== "string" ||
    !tokens.refresh_token ||
    !Number.isSafeInteger(tokens.expires_in) ||
    tokens.expires_in <= 0
  )
    throw new Denied();
  const lifetime = Math.min(3600, tokens.expires_in);
  const headroom = Math.min(60, Math.floor(lifetime / 10));
  const expiresAt = Date.now() + (lifetime - headroom) * 1000;
  const user = await member(cfg, tokens.access_token);
  return issue(
    cfg,
    origin,
    user,
    unlock,
    verifiedBinding(cfg, user.id, tokens.access_token, previous),
    tokens.access_token,
    expiresAt,
    tokens.refresh_token,
  );
}

function rotate(cfg: Config, refresh: string) {
  return call<Tokens>(
    cfg,
    "/auth/v1/token?grant_type=refresh_token",
    "POST",
    undefined,
    {
      refresh_token: refresh,
    },
  );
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
  const origin = req.headers.get("origin")!;
  if (!cfg)
    return action === "logout"
      ? clear(502)
      : reply(503, { unconfigured: true });
  try {
    if (action === "session" || action === "check" || action === "logout") {
      const access = credential(
        cfg,
        origin,
        "nc-access",
        req.cookies.get("nc-access")?.value,
      );
      const refresh = credential(
        cfg,
        origin,
        "nc-refresh",
        req.cookies.get("nc-refresh")?.value,
      );
      if (
        access &&
        refresh &&
        access.binding?.sessionTag !== refresh.binding?.sessionTag
      )
        throw new Denied();
      let binding = access?.binding ?? refresh?.binding;
      // A delayed logout/check from another tab must not affect a new login.
      // This additional guard can deny a request, never authenticate one.
      if (
        (access || refresh) &&
        body.sessionTag !== undefined &&
        (!binding || body.sessionTag !== binding.sessionTag)
      )
        return reply(409);

      if (action === "logout") {
        const token =
          access?.token ??
          (refresh
            ? (await rotate(cfg, refresh.token)).access_token
            : undefined);
        if (token)
          await call(cfg, "/auth/v1/logout?scope=local", "POST", token);
        return clear(200);
      }

      if (
        (access || refresh) &&
        !allowSession(cfg, "session", access?.token || refresh?.token || "")
      )
        return limited();
      const unlock = action === "session";
      if (
        access &&
        !(refresh && access.binding && access.expiresAt <= Date.now() + 60000)
      ) {
        try {
          const user = await member(cfg, access.token);
          binding = verifiedBinding(cfg, user.id, access.token, binding);
          // Legacy token pairs have no shared proof. Rotate them once and
          // enforce continuity before issuing either new encrypted cookie.
          if (!refresh || refresh.binding)
            return issue(
              cfg,
              origin,
              user,
              unlock,
              binding,
              access.token,
              access.expiresAt || Date.now() + 300000,
              refresh?.token,
            );
        } catch (e) {
          if (!(e instanceof AccessRejected) || !refresh) throw e;
        }
      }
      if (!refresh) return clear(401);
      return await issueRotated(
        cfg,
        origin,
        unlock,
        await rotate(cfg, refresh.token),
        binding,
      );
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
    return await issueRotated(cfg, origin, false, tokens);
  } catch (e) {
    if (action === "logout") return clear(502);
    return e instanceof Denied
      ? clear(401)
      : e instanceof TooMany
      ? limited()
      : reply(503);
  }
}
