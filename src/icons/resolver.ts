import { fetchIconifyIcon } from "./api-fetcher.js";
import { parseIconName } from "./normalize.js";
import { getStaticIcon, iconAliases } from "./registry.js";
import { iconNodeSources } from "./sources.js";
import type { IconData, ResuxIconsConfig } from "./types.js";

let warnedMissingNodeSources = false;

/**
 * A resolver imported directly (resuxjs/dist/icons/resolver.js) never loads the Node entry that registers the icon
 * sources, so custom collections and installed @iconify-json packages are unavailable and the lookup falls through to
 * the built-in set and then to a network fetch. Nothing throws and nothing looks wrong. Say so once per process, at the
 * first name the static set cannot answer, which is the moment the downgrade actually happens.
 */
function warnWhenNodeSourcesAreMissing(): void {
  if (warnedMissingNodeSources) return;
  const sources = iconNodeSources();
  if (sources.loadLocalSvgIcon || sources.loadLocalSvgIconSync || sources.loadOfflineIcon) return;
  if (typeof process === "undefined" || !process.versions?.node) return;
  warnedMissingNodeSources = true;
  console.warn(
    "[resux-icons] No Node icon sources are registered, so custom SVG collections and installed @iconify-json packages "
    + "cannot be used. Import the icons from the package entry (resuxjs/icons) instead of a direct path such as "
    + "resuxjs/dist/icons/resolver.js: the entry registers them. Until then, names outside the built-in set fall back "
    + "to a network fetch from the Iconify API.",
  );
}

export function resolveIconSync(
  rawName: string,
  config?: ResuxIconsConfig
): IconData | null {
  const aliases = { ...iconAliases, ...config?.aliases };
  const parsed = parseIconName(rawName, aliases, config?.collections);

  if (parsed) {
    const { prefix, name } = parsed;
    const normalizedKey = `${prefix}:${name}`;

    // 1. Local custom SVG
    if (prefix === "custom" || prefix === "local") {
      const local = iconNodeSources().loadLocalSvgIconSync?.(name, config?.customCollectionsDir) ?? null;
      if (local) return local;
    }

    // 2. Offline @iconify-json bundle (installed collection takes precedence over static fallback)
    const offline = iconNodeSources().loadOfflineIcon?.(prefix, name) ?? null;
    if (offline) return offline;

    // 3. Static fallback registry
    const staticData = getStaticIcon(normalizedKey) ?? getStaticIcon(rawName);
    if (staticData) return staticData;
  }

  // 4. Raw static registry check (for direct names like "hamburger")
  const staticIcon = getStaticIcon(rawName) ?? null;
  if (!staticIcon) {
    warnWhenNodeSourcesAreMissing();
  }
  return staticIcon;
}

export async function resolveIconAsync(
  rawName: string,
  config?: ResuxIconsConfig
): Promise<IconData | null> {
  const syncResult = resolveIconSync(rawName, config);
  if (syncResult) return syncResult;

  const aliases = { ...iconAliases, ...config?.aliases };
  const parsed = parseIconName(rawName, aliases, config?.collections);
  if (!parsed) return null;

  const { prefix, name } = parsed;

  // 1. Try local async if custom
  if (prefix === "custom" || prefix === "local") {
    const local = (await iconNodeSources().loadLocalSvgIcon?.(name, config?.customCollectionsDir)) ?? null;
    if (local) return local;
  }

  // 2. Fall back to remote Iconify API fetcher
  return fetchIconifyIcon(`${prefix}:${name}`, config?.apiProvider);
}
