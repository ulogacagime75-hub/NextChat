import { derive, type Config } from "./server";

// Supplement the edge limit. Never retain an email, IP, password or raw token.
// This small process-local window is deliberately not a global lockout.
export function createBudget(maxPerKey = 6, maxTotal = 60) {
  const counts = new Map<string, number>();
  let resetAt = 0;
  let total = 0;
  return (cfg: Config, action: string, email: string, now = Date.now()) => {
    if (now >= resetAt) {
      counts.clear();
      total = 0;
      resetAt = now + 60_000;
    }
    if (total >= maxTotal) return false;
    const key = derive(cfg, "budget:v1:" + action + ":" + email);
    const used = counts.get(key) ?? 0;
    if (used >= (action === "recover" ? 1 : maxPerKey)) return false;
    counts.set(key, used + 1);
    total++;
    return true;
  };
}
export const allowAttempt = createBudget();

export const allowSession = createBudget(24, 120);
export const allowSync = createBudget(48, 180);
export async function readAccountBody(request: Request, maxBytes = 8192) {
  if (!request.body || Number(request.headers.get("content-length")) > maxBytes)
    return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > maxBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
    const data = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
    return data && typeof data === "object" && !Array.isArray(data)
      ? data
      : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
