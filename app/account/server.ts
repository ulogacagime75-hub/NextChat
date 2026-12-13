import { createHmac, timingSafeEqual } from "node:crypto";

export function settings() {
  const origin = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  const secret = process.env.NEXTCHAT_VAULT_SECRET;
  if (
    !origin ||
    !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin) ||
    !key?.startsWith("sb_publishable_") ||
    !secret ||
    !/^[a-f\d]{64}$/i.test(secret)
  )
    return null;
  return { origin, key, secret };
}
export type Config = NonNullable<ReturnType<typeof settings>>;
export function derive(config: Config, purpose: string) {
  return createHmac("sha256", config.secret)
    .update(config.origin + "|" + purpose)
    .digest("hex");
}
export function ticketValid(value: string) {
  const config = settings();
  const [uid, until, sig, ...rest] = value.split(".");
  if (
    !config ||
    !uid ||
    !until ||
    !sig ||
    rest.length ||
    !/^[0-9a-f]{64}$/.test(sig) ||
    !Number.isSafeInteger(Number(until)) ||
    Number(until) <= Date.now()
  )
    return false;
  return timingSafeEqual(
    new TextEncoder().encode(sig),
    new TextEncoder().encode(derive(config, "api:" + uid + "." + until)),
  );
}
