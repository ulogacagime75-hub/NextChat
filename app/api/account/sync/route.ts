import { attest } from "../../../account/attest";
import { SyncError } from "../../../account/chunks";
import type { NextRequest } from "next/server";
import {
  reply,
  limited,
  member,
  TooMany,
  Denied,
  AccessRejected,
  revoked,
  validRequest,
} from "../../../account/auth-server";
import { allowSync, readAccountBody } from "../../../account/limits";
import { settings } from "../../../account/server";
import { credential, verifiedBinding } from "../../../account/session-server";
import { syncEnabled } from "../../../account/site";
import { operation, maxPayload } from "../../../account/protocol";
export const runtime = "nodejs";

// The access cookie is scoped to /api/account. Never accept a bearer token,
// owner, filter or destination from a query string. Do not refresh here.
export async function POST(req: NextRequest) {
  if (!syncEnabled() || !validRequest(req)) return reply(403);
  const raw = req.cookies.get("nc-access")?.value;
  if (!raw) return reply(401);
  const cfg = settings();
  if (!cfg) return reply(503);
  let ticket;
  try {
    ticket = credential(cfg, req.headers.get("origin")!, "nc-access", raw);
  } catch {
    return revoked();
  }
  if (!ticket) return reply(401);
  const access = ticket.token;
  if (!allowSync(cfg, "sync", access)) return limited();
  const body = await readAccountBody(req, maxPayload + 2048);
  if (!body) return reply(400);
  const { owner, ...input } = body;
  const job = operation(input);
  if (!job || typeof owner !== "string") return reply(400);
  try {
    const user = await member(cfg, access);
    // A delayed request from a previous document must fail after account switch.
    if (user.id !== owner) return revoked(403);
    if (ticket.binding) verifiedBinding(cfg, user.id, access, ticket.binding);
    const base = "/rest/v1/nc_versions";
    const filter = "?user_id=eq." + user.id;
    const db = async (path: string, data?: object) => {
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
      if (!response.ok)
        throw new SyncError(
          [401, 403, 409, 413, 422, 429].includes(response.status)
            ? response.status
            : 503,
        );
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new SyncError(503);
      return rows;
    };
    const getParts = (id: string, tags: string[], onlyTags = false) =>
      db(
        "/rest/v1/nc_chunks" +
          filter +
          "&id=eq." +
          id +
          "&tag=in.(" +
          tags.join(",") +
          ")&select=" +
          (onlyTags ? "tag" : "tag,payload") +
          "&limit=" +
          tags.length,
      );
    let rows;
    switch (job.op) {
      case "stage":
      case "write": {
        const proof = await attest(cfg, user.id, access, job, (tags) =>
          getParts(job.id, tags),
        );
        rows = await db("/rest/v1/rpc/nc_store", proof);
        if (
          rows.length !== 1 ||
          rows[0].id !== job.id ||
          rows[0].rev !== proof.p_rev
        )
          return reply(503);
        return reply(200, { rows: [{ id: job.id, rev: proof.p_rev }] });
      }
      case "find":
      case "parts": {
        rows = await getParts(job.id, job.tags, job.op === "find");
        return reply(200, {
          rows: rows.map(({ tag, payload }) =>
            job.op === "parts" ? { tag, payload } : { tag },
          ),
        });
      }
      case "heads":
        rows = await db("/rest/v1/rpc/nc_heads", { after_id: job.after });
        break;
      case "history":
        rows = await db(
          base +
            filter +
            "&id=eq." +
            job.id +
            "&select=id,rev,kind,created_at&order=rev.desc&limit=8",
        );
        break;
      case "read":
        rows = await db(
          base +
            filter +
            "&id=eq." +
            job.id +
            "&rev=eq." +
            job.rev +
            "&select=id,rev,kind,payload&limit=1",
        );
        break;
    }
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
    if (e instanceof SyncError)
      return e.status === 429 ? limited() : reply(e.status);
    if (e instanceof AccessRejected) return reply(401);
    if (e instanceof Denied) return revoked();
    return e instanceof TooMany ? limited() : reply(503);
  }
}
