import {
  DEFAULT_ICON_API_PROVIDER,
  ICON_FETCH_MAX_BYTES,
  ICON_FETCH_TIMEOUT_MS,
} from "./constants.js";
import { defaultIconCache, type IconCacheManager } from "./cache.js";
import { normalizeIconApiProvider, parseIconName } from "./normalize.js";
import { parseSvgText } from "./parser.js";
import { getStaticIcon, iconAliases } from "./registry.js";
import { fetchResuxGuardedUrlWithFetch, loopbackPortOf } from "../security/guarded-url.js";
import type { IconData } from "./types.js";

export function fetchIconifyIcon(
  rawName: string,
  apiProvider: string = DEFAULT_ICON_API_PROVIDER,
  cache: IconCacheManager = defaultIconCache
): Promise<IconData | null> {
  const direct = getStaticIcon(rawName);
  if (direct) return Promise.resolve(direct);

  const parsed = parseIconName(rawName, iconAliases);
  if (!parsed) return Promise.resolve(null);

  const normalizedKey = `${parsed.prefix}:${parsed.name}`;
  const staticFallback = getStaticIcon(normalizedKey) ?? getStaticIcon(rawName);
  if (staticFallback) {
    return Promise.resolve(staticFallback);
  }
  const provider = normalizeIconApiProvider(apiProvider);
  const cacheKey = `${provider}::${normalizedKey}`;

  const cached = cache.get(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }

  const pending = cache.getPending(cacheKey);
  if (pending) {
    return pending;
  }

  const url = `${provider}/${encodeURIComponent(parsed.prefix)}/${encodeURIComponent(parsed.name)}.svg`;

  const fetchPromise = cache.runWithSlot(async () => {
    try {
      // Through the shared guard. The provider is a configured URL, so a self-hosted Iconify on localhost keeps
      // working - the carve-out is granted when the configured provider is itself loopback - while a provider that
      // redirects to another private address is refused instead of followed. The body cap is this fetcher's own.
      const fetched = await fetchResuxGuardedUrlWithFetch(new URL(url), {
        protocols: [new URL(provider).protocol],
        maxBytes: ICON_FETCH_MAX_BYTES,
        timeoutMs: ICON_FETCH_TIMEOUT_MS,
        trustedLoopbackPort: loopbackPortOf(new URL(provider)),
        trustedLoopbackOrigin: loopbackPortOf(new URL(provider)) === undefined ? undefined : new URL(provider).origin,
        noun: "Icon",
      });
      if (!fetched.response.ok) return null;
      const svgText = fetched.body && fetched.body.byteLength > 0
        ? new TextDecoder().decode(fetched.body as Uint8Array)
        : null;
      if (!svgText) return null;
      const data = parseSvgText(svgText);
      if (data) {
        cache.set(cacheKey, data);
      }
      return data;
    } catch {
      return null;
    }
  }).finally(() => {
    cache.deletePending(cacheKey);
  });

  cache.setPending(cacheKey, fetchPromise);
  return fetchPromise;
}
