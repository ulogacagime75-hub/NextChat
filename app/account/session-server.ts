// Node-only. Neither cookie is a substitute for checking Auth and membership.
// Bind each envelope to its purpose, the site origin and the Supabase project.
// Never use the account's chat encryption key for cookie protection.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { derive, type Config } from "./server";
import { Denied } from "./auth-server";

export const refreshLifetime = 30 * 24 * 60 * 60;
const prefix = "nc1~";
type Purpose = "nc-access" | "nc-refresh";
export type SessionBinding = { owner: string; sessionTag: string };
export type Credential = {
  token: string;
  expiresAt: number;
  binding?: SessionBinding;
};

// A view over the same bytes so wiping a derived key also clears its Buffer.
function bytes(buffer: Buffer) {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function wrappingKey(cfg: Config, origin: string, purpose: Purpose) {
  return bytes(
    Buffer.from(derive(cfg, "cookie:v1:" + origin + ":" + purpose), "hex"),
  );
}

export function sealCredential(
  cfg: Config,
  origin: string,
  purpose: Purpose,
  token: string,
  expiresAt: number,
  binding: SessionBinding,
) {
  const key = wrappingKey(cfg, origin, purpose);
  try {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, bytes(nonce));
    const payload = JSON.stringify({ token, expiresAt, binding });
    const data = Buffer.concat(
      [
        nonce,
        cipher.update(payload, "utf8"),
        cipher.final(),
        cipher.getAuthTag(),
      ].map(bytes),
    );
    const sealed = prefix + data.toString("base64url");
    // Don't silently drop one half of a token pair in a browser cookie jar.
    if (sealed.length > 3950) throw Error("Credential exceeds cookie capacity");
    return sealed;
  } finally {
    key.fill(0);
  }
}

export function credential(
  cfg: Config,
  origin: string,
  purpose: Purpose,
  raw: string | undefined,
): Credential | undefined {
  if (!raw) return;
  if (!raw.startsWith(prefix)) {
    // Old cookies are consumed only as provider credentials. They have no
    // trusted binding and are rotated/wrapped by the next account check.
    if (!/^[a-zA-Z0-9._-]{1,4096}$/.test(raw)) throw new Denied();
    return { token: raw, expiresAt: 0 };
  }
  const key = wrappingKey(cfg, origin, purpose);
  try {
    const body = raw.slice(prefix.length);
    const rawBytes = Buffer.from(body, "base64url");
    if (rawBytes.length <= 28 || rawBytes.toString("base64url") !== body)
      throw new Denied();
    const data = bytes(rawBytes);
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(-16));
    const payload = JSON.parse(
      Buffer.concat(
        [cipher.update(data.subarray(12, -16)), cipher.final()].map(bytes),
      ).toString("utf8"),
    );
    if (
      !Number.isSafeInteger(payload.expiresAt) ||
      typeof payload.token !== "string" ||
      !payload.token ||
      typeof payload.binding?.owner !== "string" ||
      !/^[a-f0-9]{64}$/.test(payload.binding.sessionTag)
    )
      throw new Denied();
    if (payload.expiresAt <= Date.now()) return;
    return payload as Credential;
  } catch {
    // A damaged or wrong-purpose envelope must never become a raw fallback.
    throw new Denied();
  } finally {
    key.fill(0);
  }
}

// Called AFTER the provider's user check and the member query under RLS.
// The JWT payload is useful only for continuity, never for authentication.
export function verifiedBinding(
  cfg: Config,
  owner: string,
  token: string,
  previous?: SessionBinding,
): SessionBinding {
  if (previous && previous.owner !== owner) throw new Denied();
  const parts = token.split(".");
  let sessionTag: string;
  if (parts.length === 3) {
    try {
      const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
      if (
        claims.sub !== owner ||
        typeof claims.session_id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(
          claims.session_id,
        )
      )
        throw new Denied();
      sessionTag = derive(cfg, "session:v1:" + owner + ":" + claims.session_id);
    } catch {
      throw new Denied();
    }
  } else {
    // Opaque credentials have no provider session ID. A rotation inherits
    // the binding of the authenticated refresh envelope for the same owner.
    sessionTag =
      previous?.sessionTag ?? derive(cfg, "opaque:v1:" + owner + ":" + token);
  }
  if (previous && sessionTag !== previous.sessionTag) throw new Denied();
  return { owner, sessionTag };
}
