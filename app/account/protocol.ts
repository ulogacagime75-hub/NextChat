export type Kind = "auto" | "manual";
export type Head = { id: string; rev: number };
export type Version = Head & { kind: Kind; created_at: string };
export type Envelope = Head & { kind: Kind; payload: string };
export type Operation =
  | { op: "heads"; after: string }
  | { op: "history"; id: string }
  | ({ op: "read" } & Head)
  | ({ op: "write" } & Envelope);
export const maxPayload = 720000;
export const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export const validRev = (rev: unknown): rev is number =>
  typeof rev === "number" &&
  Number.isInteger(rev) &&
  rev > 0 &&
  rev <= 2147483647;
export const validKind = (kind: unknown): kind is Kind =>
  kind === "auto" || kind === "manual";
export function validPayload(p: unknown): p is string {
  return (
    typeof p === "string" &&
    p.length >= 108 &&
    p.length <= maxPayload &&
    p.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(p)
  );
}
export function operation(x: Record<string, unknown>): Operation | null {
  const { op, id, rev, kind, payload, after } = x;
  const size = Object.keys(x).length;
  if (op === "heads" && size === 2 && (after === "" || validId(after)))
    return { op, after };
  if (!validId(id)) return null;
  if (op === "history" && size === 2) return { op, id };
  if (!validRev(rev)) return null;
  if (op === "read" && size === 3) return { op, id, rev };
  if (op === "write" && size === 5 && validKind(kind) && validPayload(payload))
    return { op, id, rev, kind, payload };
  return null;
}
