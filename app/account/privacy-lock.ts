// This is a browser preference, not proof of identity. It contains no email,
// account ID, password, cryptographic key, or credential. Only a fresh login
// can replace a locked epoch. Page reloads must not reset the idle deadline.
export const privacyKey = "nc:device-lock:v1";
export type LockDelay = number | null;
export type DeviceLock = {
  minutes: number;
  activity: number;
  epoch: string | null;
};

export function loadPrivacy(): DeviceLock | null {
  const raw = localStorage.getItem(privacyKey);
  if (raw === null) return null;
  const entry = JSON.parse(raw);
  if (
    !Number.isSafeInteger(entry?.minutes) ||
    entry.minutes < 0 ||
    entry.minutes > 1440 ||
    !Number.isSafeInteger(entry.activity) ||
    (entry.epoch !== null && typeof entry.epoch !== "string")
  ) {
    throw Error("Invalid lock preference");
  }
  return entry;
}

export function setPrivacy(minutes: LockDelay, epoch: string | null) {
  if (minutes === null) {
    localStorage.removeItem(privacyKey);
    return null;
  }
  if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 1440)
    throw Error("Invalid delay");
  const entry = { minutes, epoch, activity: Date.now() };
  localStorage.setItem(privacyKey, JSON.stringify(entry));
  return entry;
}

export function lockDue(
  entry: DeviceLock | null,
  epoch: string | null,
  hidden: boolean,
) {
  if (!entry) return false;
  const elapsed = Date.now() - entry.activity;
  if (entry.epoch !== epoch || elapsed < 0) return true;
  return entry.minutes === 0 ? hidden : elapsed >= entry.minutes * 60_000;
}

// An immediate lock also covers an OS process kill without a visibility or
// pagehide event. Permit exactly the fresh document opened by a password login.
// This is a UI hand-off only: cold boot must still obtain a real server grant.
const handoff = "nc:privacy-handoff:v1";
export function afterLogin(epoch: string) {
  const entry = loadPrivacy();
  if (!entry) return;
  setPrivacy(entry.minutes, epoch);
  if (entry.minutes === 0) sessionStorage.setItem(handoff, epoch);
}
export function hasHandoff(epoch: string | null) {
  return epoch !== null && epoch === sessionStorage.getItem(handoff);
}
export function consumeHandoff() {
  sessionStorage.removeItem(handoff);
}
