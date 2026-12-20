export type Kind = "auto" | "manual";
export type Head = { id: string; rev: number };
export type Version = Head & { kind: Kind; created_at: string };
export type Envelope = Head & { kind: Kind; payload: string };
export type Piece = { tag: string; payload: string };
export type Operation =
  | { op: "heads"; after: string }
  | { op: "history"; id: string }
  | ({ op: "read" } & Head)
  | { op: "find" | "parts"; id: string; tags: string[] }
  | { op: "stage"; id: string; pieces: Piece[] }
  | ({ op: "write" } & Envelope);
export const blockBytes = 256 * 1024,
  maxBytes = 8 * 1024 * 1024,
  batch = 4;
export const maxPayload = 349580 * batch + 2048;
export const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export const validRev = (rev: unknown): rev is number =>
  typeof rev === "number" &&
  Number.isInteger(rev) &&
  rev > 0 &&
  rev <= 2147483647;
export const validKind = (kind: unknown): kind is Kind =>
  kind === "auto" || kind === "manual";
export const validTag = (v: unknown): v is string =>
  typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export function validPayload(p: unknown, part = false): p is string {
  return (
    typeof p === "string" &&
    p.length >= (part ? 56 : 108) &&
    p.length <= (part ? 349580 : 8192) &&
    p.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(p)
  );
}
export function operation(x: Record<string, unknown>): Operation | null {
  const { op, id, rev, kind, payload, after, tags, pieces } = x;
  const size = Object.keys(x).length;
  if (op === "heads" && size === 2 && (after === "" || validId(after)))
    return { op, after };
  if (!validId(id)) return null;
  if (op === "history" && size === 2) return { op, id };
  if (
    (op === "find" || op === "parts") &&
    size === 3 &&
    Array.isArray(tags) &&
    tags.length &&
    tags.length <= (op === "find" ? 33 : batch) &&
    tags.every(validTag)
  )
    return { op, id, tags };
  if (
    op === "stage" &&
    size === 3 &&
    Array.isArray(pieces) &&
    pieces.length &&
    pieces.length <= batch &&
    pieces.every(
      (p) =>
        p &&
        Object.keys(p).length === 2 &&
        validTag(p.tag) &&
        validPayload(p.payload, true),
    )
  )
    return { op, id, pieces };
  if (!validRev(rev)) return null;
  if (op === "read" && size === 3) return { op, id, rev };
  if (op === "write" && size === 5 && validKind(kind) && validPayload(payload))
    return { op, id, rev, kind, payload };
  return null;
}
