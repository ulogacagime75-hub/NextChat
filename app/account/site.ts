// Only the approved private deployment may contact this project's Auth server.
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
