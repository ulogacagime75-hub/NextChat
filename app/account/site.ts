// Server-side gates. Never select a mode from a request header or URL.
export function phoneOnly() {
  return process.env.PHONE_CHECK_ONLY_BUILD === "1";
}

export function passwordRecoveryEnabled() {
  return !phoneOnly() && process.env.NEXTCHAT_PASSWORD_RECOVERY === "1";
}

// Only the approved test deployment may contact this project's Auth server.
export const testHost = "nextchat-cloud-sync-9jjw.netlify.app";

export function trustedOrigin(origin: string, host: string | null) {
  try {
    const url = new URL(origin);
    if (url.origin !== origin || url.host !== host) return false;
    if (origin === "https://" + testHost)
      return !process.env.CONTEXT || process.env.CONTEXT === "production";
    return (
      !process.env.NETLIFY &&
      (!process.env.CONTEXT || process.env.CONTEXT === "dev") &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      ["https:", "http:"].includes(url.protocol)
    );
  } catch {
    return false;
  }
}

export function syncEnabled() {
  const proof = process.env.NEXTCHAT_SYNC_SIGNING_KEY;
  return (
    !phoneOnly() &&
    process.env.NEXTCHAT_CLOUD_SYNC === "1" &&
    !!proof &&
    /^[0-9a-f]{64}$/.test(proof) &&
    proof !== process.env.NEXTCHAT_VAULT_SECRET?.toLowerCase()
  );
}
