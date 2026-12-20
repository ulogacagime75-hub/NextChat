// An in-memory local lease can only be extended by the account server.
// Neither a UI event, a successful sync nor re-opening a tab creates a lease.
export const localLifetime = 24 * 60 * 60 * 1000;
export const heartbeat = 120_000;
export const freshFor = 15_000;

export class TemporaryFailure extends Error {
  constructor(readonly cooldown = 0) {
    super("Temporarily unavailable");
  }
}

// performance.now() may stop during mobile sleep; Date.now() can roll back.
// Use the larger elapsed time and never accept a backwards wall clock.
export function localLease() {
  const wall = Date.now(),
    mono = performance.now();
  let previous = wall;
  return () => {
    const now = Date.now();
    if (now < previous) return -1;
    previous = now;
    return Math.max(now - wall, performance.now() - mono);
  };
}

export function retryDelay(attempt: number) {
  return Math.min(120_000, 1000 * 3 ** Math.min(attempt, 5));
}

export function retryAfter(header?: string | null) {
  const value = header?.trim() ?? "";
  const delay = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - Date.now();
  return Math.max(60_000, Number.isFinite(delay) ? delay : 0);
}

export function nextCheck(expiresAt: unknown) {
  return typeof expiresAt === "number" && Number.isFinite(expiresAt)
    ? Math.min(heartbeat, Math.max(5_000, expiresAt - Date.now() - 30_000))
    : heartbeat;
}
