import type { NextRequest } from "next/server";
import {
  reply,
  limited,
  member,
  TooMany,
  Denied,
  validRequest,
} from "../../../account/auth-server";
import { allowSync, readAccountBody } from "../../../account/limits";
import { settings } from "../../../account/server";
import { syncEnabled } from "../../../account/site";
import { operation, maxPayload } from "../../../account/protocol";
export const runtime = "nodejs";

// The access cookie is scoped to /api/account. Never accept a bearer token,
// owner, filter or destination from a query string. Do not refresh here.
export async function POST(req: NextRequest) {
  if (!syncEnabled() || !validRequest(req)) return reply(403);
  const access = req.cookies.get("nc-access")?.value;
  if (!access) return reply(401);
  const cfg = settings();
  if (!cfg) return reply(503);
  if (!allowSync(cfg, "sync", access)) return limited();
  const body = await readAccountBody(req, maxPayload + 2048);
  if (!body) return reply(400);
  const { owner, ...input } = body;
  const job = operation(input);
  if (!job || typeof owner !== "string") return reply(400);
  try {
    const user = await member(cfg, access);
    // A delayed request from a previous document must fail after account switch.
    if (user.id !== owner) return reply(403);
    const base = "/rest/v1/nc_versions";
    const filter = "?user_id=eq." + user.id;
    let path: string, data: object | undefined;
    switch (job.op) {
      case "heads":
        path = "/rest/v1/rpc/nc_heads";
        data = { after_id: job.after };
        break;
      case "history":
        path =
          base +
          filter +
          "&id=eq." +
          job.id +
          "&select=id,rev,kind,created_at&order=rev.desc&limit=8";
        break;
      case "read":
        path =
          base +
          filter +
          "&id=eq." +
          job.id +
          "&rev=eq." +
          job.rev +
          "&select=id,rev,kind,payload&limit=1";
        break;
      case "write":
        path = base + "?select=id,rev";
        data = {
          id: job.id,
          rev: job.rev,
          kind: job.kind,
          payload: job.payload,
        };
        break;
    }
    const response = await fetch(cfg.origin + path, {
      method: data ? "POST" : "GET",
      headers: {
        apikey: cfg.key,
        Authorization: "Bearer " + access,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: data ? JSON.stringify(data) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 429) return limited();
    if (!response.ok)
      return reply(
        [401, 403, 409, 413].includes(response.status) ? response.status : 503,
      );
    const rows = await response.json();
    if (!Array.isArray(rows)) return reply(503);
    if (
      job.op === "write" &&
      (rows.length !== 1 || rows[0].id !== job.id || rows[0].rev !== job.rev)
    )
      return reply(503);
    return reply(200, {
      rows: rows.map(({ id, rev, kind, payload, created_at }) => ({
        id,
        rev,
        ...(job.op === "read"
          ? { kind, payload }
          : job.op === "history"
          ? { kind, created_at }
          : {}),
      })),
    });
  } catch (e) {
    return e instanceof TooMany
      ? limited()
      : reply(e instanceof Denied ? 401 : 503);
  }
}
