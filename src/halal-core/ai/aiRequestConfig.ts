const DEFAULT_AI_TIMEOUT_MS = 15_000;
const MAX_AI_TIMEOUT_MS = 120_000;

export function validateAiEndpoint(endpoint: string): URL {
  const url = new URL(endpoint);
  const hostname = url.hostname.toLowerCase();
  const isLocalhost = hostname === "localhost"
    || hostname === "127.0.0.1"
    || hostname === "::1"
    || hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalhost)) {
    throw new Error("RESUX_AI_ENDPOINT must use HTTPS, except for localhost development endpoints.");
  }
  if (url.username || url.password) {
    throw new Error("RESUX_AI_ENDPOINT must not contain URL credentials.");
  }
  return url;
}

export function resolveAiTimeoutMs(value = process.env.RESUX_AI_TIMEOUT_MS): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_AI_TIMEOUT_MS;
  }
  return Math.min(Math.max(1, Math.floor(parsed)), MAX_AI_TIMEOUT_MS);
}
