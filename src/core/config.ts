import type { ResuxConfigInput } from "../runtime/index.js";

export interface ResuxResolvedConfig extends ResuxConfigInput {
  builder: string;
  serverBuilder: string;
  buildDir: string;
  compatibilityDate: string;
}

export const DEFAULT_RESUX_BUILD_DIR = ".resux";
export const RESUX_CLIENT_ASSET_DIR = "__resux";

const DEFAULT_COMPATIBILITY_DATE = "2026-05-20";
const NUXT_BUILD_DIR_SEGMENT = /(^|[\\/])\.nuxt(?=([\\/]|$))/g;
const NUXT_CLIENT_ASSET_SEGMENT = /(^|[\\/])_nuxt(?=([\\/]|$))/g;

/**
 * Keeps framework-owned generated paths branded as Resux.
 *
 * This also protects projects migrated from Nuxt configuration from producing
 * paths such as `.nuxt/dist/client/_nuxt/client-enhancements.mjs`.
 */
export function normalizeResuxGeneratedPath(value: string): string {
  return value
    .replace(NUXT_BUILD_DIR_SEGMENT, `$1${DEFAULT_RESUX_BUILD_DIR}`)
    .replace(NUXT_CLIENT_ASSET_SEGMENT, `$1${RESUX_CLIENT_ASSET_DIR}`);
}

/**
 * Resolves user configuration into the complete framework configuration with
 * safe defaults for builders, generated paths, and compatibility behavior.
 */
// The top-level keys the framework reads. Modules can add their own keys, so an unknown key is a warning rather than
// an error: a config typo should never block a deploy, and a module-owned key must not be treated as a mistake.
// Every top-level key the framework reads itself. A key missing from here is a key the framework reads and then warns
// its own user about: `halalAI` and `projectType` were both read by the compiler and both printed "is not a recognised
// Resux config key" on 1.11.1, in the first config a project copies from the halal guide. Keys a module reads belong in
// that module's `meta.configKey`, not here, and are claimed before this list is consulted.
const RESUX_KNOWN_CONFIG_KEYS = [
  "app",
  "builder",
  "buildDir",
  "compatibilityDate",
  "css",
  "deploy",
  "halalAI",
  "i18n",
  "image",
  "modules",
  "packages",
  "projectType",
  "routeRules",
  "router",
  "runtimeConfig",
  "serverBuilder",
  "snapshot",
  "video",
];

const warnedConfigKeys = new Set<string>();

/**
 * True when two strings differ by at most one inserted, deleted or replaced character. Shared with the media and config
 * diagnostics so a near-miss suggestion is computed the same way everywhere.
 */
export function isOneEditApart(left: string, right: string): boolean {
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left];
  if (longer.length - shorter.length > 1) {
    return false;
  }
  let index = 0;
  while (index < shorter.length && shorter[index] === longer[index]) {
    index += 1;
  }
  if (shorter.length === longer.length) {
    return shorter.slice(index + 1) === longer.slice(index + 1);
  }
  return shorter.slice(index) === longer.slice(index + 1);
}

/**
 * Warns about a top-level config key the framework does not read. A key one edit away from a real one names the likely
 * intent, which is what a typo needs; anything else only says it is not recognised.
 */
export function warnOnUnknownConfigKeys(
  input: Record<string, unknown>,
  claimedKeys: readonly string[] = [],
): void {
  if (typeof console === "undefined" || typeof console.warn !== "function") {
    return;
  }
  const claimed = new Set(claimedKeys.map((key) => key.trim()).filter(Boolean));
  for (const key of Object.keys(input)) {
    const normalized = key.trim();
    if (!normalized || RESUX_KNOWN_CONFIG_KEYS.includes(normalized) || claimed.has(normalized)) {
      continue;
    }
    // A policy key in the main config is a dead end: halalAI and projectType are read from resux.halal.config.ts, and
    // "not a recognised key" left the reader nowhere to go - one project put its policy here and the scan ran on the
    // defaults. Name the file that is read instead.
    if (normalized === "halalAI" || normalized === "projectType") {
      if (warnedConfigKeys.has(`${normalized}:halal-file`)) {
        continue;
      }
      warnedConfigKeys.add(`${normalized}:halal-file`);
      console.warn(
        `[resux] Warning: "${normalized}" is read from resux.halal.config.ts, not from this config. A policy set here is ignored and the scan runs on the defaults, so move it there.`,
      );
      continue;
    }
    const suggestion = RESUX_KNOWN_CONFIG_KEYS.find((candidate) =>
      isOneEditApart(normalized.toLowerCase(), candidate.toLowerCase()),
    );
    if (warnedConfigKeys.has(`${normalized}:${suggestion ?? ""}`)) {
      continue;
    }
    warnedConfigKeys.add(`${normalized}:${suggestion ?? ""}`);
    console.warn(
      suggestion
        ? `[resux] Warning: Unknown config key "${normalized}". Did you mean "${suggestion}"?`
        : `[resux] Warning: "${normalized}" is not a recognised Resux config key. Modules can add their own top-level keys; ignore this warning if a module provides it.`,
    );
  }
}

const RESUX_SUPPORTED_BUILDERS = ["vite"] as const;
const RESUX_SUPPORTED_SERVER_BUILDERS = ["nitro"] as const;

function readSupportedValue(
  value: unknown,
  supported: readonly string[],
  field: string,
  fallback: string,
): string {
  const resolved = readString(value, fallback);
  if (!supported.includes(resolved)) {
    throw new Error(
      `[resux] Unsupported ${field} "${resolved}". Resux supports ${supported.map((entry) => `"${entry}"`).join(", ")}.`,
    );
  }
  return resolved;
}


/**
 * A top-level `image` block is what the media guide documents, and the client reads the same settings from
 * `runtimeConfig.public.image` - `readClientImageConfig` in the client runtime looks there and nowhere else. The block
 * was therefore a silent no-op: a project that wrote it, as the guide shows, kept every default. Folding it into the
 * public runtime config is what makes the documented shape the shape that works, and an explicit
 * `runtimeConfig.public.image` still wins, because that is the more specific setting.
 */
function foldImageConfigIntoPublicRuntimeConfig(config: ResuxResolvedConfig): void {
  const image = (config as Record<string, unknown>).image;
  if (!image || typeof image !== "object" || Array.isArray(image)) {
    return;
  }
  const runtimeConfig = config.runtimeConfig && typeof config.runtimeConfig === "object" && !Array.isArray(config.runtimeConfig)
    ? { ...(config.runtimeConfig as Record<string, unknown>) }
    : {};
  const publicConfig = runtimeConfig.public && typeof runtimeConfig.public === "object" && !Array.isArray(runtimeConfig.public)
    ? { ...(runtimeConfig.public as Record<string, unknown>) }
    : {};
  if (publicConfig.image === undefined) {
    publicConfig.image = image;
  }
  runtimeConfig.public = publicConfig;
  (config as Record<string, unknown>).runtimeConfig = runtimeConfig;
}

export function resolveResuxConfig(
  input: Record<string, unknown>,
  options: { deferUnknownKeyWarning?: boolean } = {},
): ResuxResolvedConfig {
  if (options.deferUnknownKeyWarning !== true) {
    warnOnUnknownConfigKeys(input);
  }
  const base = { ...input } as ResuxResolvedConfig;
  foldImageConfigIntoPublicRuntimeConfig(base);
  return {
    ...base,
    builder: readSupportedValue(base.builder, RESUX_SUPPORTED_BUILDERS, "builder", "vite"),
    serverBuilder: readSupportedValue(base.serverBuilder, RESUX_SUPPORTED_SERVER_BUILDERS, "serverBuilder", "nitro"),
    buildDir: normalizeResuxGeneratedPath(readString(base.buildDir, DEFAULT_RESUX_BUILD_DIR)),
    compatibilityDate: readCompatibilityDate(base.compatibilityDate)
  };
}

/**
 * Returns a valid YYYY-MM-DD compatibility date or the framework default when
 * the input is missing, malformed, or not a real calendar date.
 */
function readCompatibilityDate(value: unknown): string {
  if (typeof value !== "string") {
    return DEFAULT_COMPATIBILITY_DATE;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return DEFAULT_COMPATIBILITY_DATE;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return DEFAULT_COMPATIBILITY_DATE;
  }

  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth ? value : DEFAULT_COMPATIBILITY_DATE;
}

/**
 * Reads a non-empty string value and otherwise returns the supplied fallback.
 */
function readString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}
