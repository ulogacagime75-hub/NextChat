// Node-only verifier. Never send the proof, key, decrypted data or raw database
// errors to the browser. The caller must have already verified this JWT.
import { createHmac, createHash } from "node:crypto";
import { hexToBytes } from "@noble/ciphers/utils";
import { xchacha20poly1305 } from "@noble/ciphers/chacha";
import { derive, type Config } from "./server";
import {
  groups,
  label,
  openPart,
  parseManifest,
  reassemble,
  requireValid,
  SyncError,
  tagFor,
} from "./chunks";
import type { Operation, Piece } from "./protocol";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
type Write = Extract<Operation, { op: "stage" | "write" }>;
export async function attest(
  cfg: Config,
  owner: string,
  token: string,
  job: Write,
  load: (tags: string[]) => Promise<Piece[]>,
) {
  const signing = process.env.NEXTCHAT_SYNC_SIGNING_KEY;
  if (
    !signing ||
    !/^([a-f0-9]{64})$/.test(signing) ||
    signing === cfg.secret.toLowerCase()
  )
    throw new SyncError(503);
  const { sub, session_id: sid } = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString("utf8"),
  );
  if (
    sub !== owner ||
    typeof sid !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(sid)
  )
    throw new SyncError(401);
  const key = hexToBytes(derive(cfg, "vault:v1:" + owner));
  const id = job.id;
  const box = {
    tag: (id: string, text: string) => tagFor(key, owner, id, text),
    decrypt(name: string, payload: string) {
      const encoded = Buffer.from(payload, "base64");
      const raw = Uint8Array.from(encoded);
      requireValid(encoded.toString("base64") === payload);
      const aad = new TextEncoder().encode(
        "nc:v1:" + owner + ":cloud:v1:" + name,
      );
      const data = xchacha20poly1305(key, raw.subarray(0, 24), aad).decrypt(
        raw.subarray(24),
      );
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        data,
      );
    },
  };
  try {
    let tags: string[], hashes: string[], data: string[];
    const rev = job.op === "stage" ? 0 : job.rev;
    const kind = job.op === "stage" ? "stage" : job.kind;
    const payload = job.op === "stage" ? "" : job.payload;
    if (job.op === "stage") {
      for (const piece of job.pieces) await openPart(box, id, piece);
      tags = job.pieces.map((p) => p.tag);
      data = job.pieces.map((p) => p.payload);
      hashes = data.map(sha);
    } else {
      let manifest;
      try {
        manifest = parseManifest(
          box.decrypt(label(id, rev, job.kind), payload),
        );
      } catch {
        throw new SyncError(422);
      }
      tags = manifest.tags;
      const text = new Map<string, string>(),
        sums = new Map<string, string>();
      for (const group of groups([...new Set(tags)])) {
        const rows = await load(group);
        requireValid(rows.length === group.length);
        for (const part of rows) {
          requireValid(group.includes(part.tag) && !text.has(part.tag));
          text.set(part.tag, await openPart(box, id, part));
          sums.set(part.tag, sha(part.payload));
        }
      }
      // Validate the exact encrypted data read back, not an upload receipt.
      await reassemble(id, manifest, text);
      hashes = tags.map((tag) => sums.get(tag)!);
      data = hashes;
    }
    const until = Math.floor(Date.now() / 1000) + 45;
    const pin = derive(cfg, "sync-pin:v2:" + owner);
    const message = [
      "nc2",
      owner,
      sid,
      until,
      pin,
      id,
      rev,
      kind,
      sha(payload),
      tags.join(","),
      hashes.join(","),
    ].join("|");
    const mac = createHmac("sha256", hexToBytes(signing))
      .update(message)
      .digest("hex");
    return {
      p_id: id,
      p_rev: rev,
      p_kind: kind,
      p_payload: payload,
      p_tags: tags,
      p_data: data,
      p_until: until,
      p_pin: pin,
      p_mac: mac,
    };
  } finally {
    key.fill(0);
  }
}
