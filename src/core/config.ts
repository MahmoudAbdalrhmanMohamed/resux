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
// `halalAI` and `projectType` are here because the framework reads them: `loadProjectPolicy` merges both from the main
// config into the policy (src/halal-core/config.ts), and the build folds that policy into the config it ships, so a
// policy set here is read and it reaches the deployment. A `resux.halal.config.*` file takes precedence when one
// exists, which is something to document, not something to warn about on a key that works.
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
  "islands",
  "modules",
  "packages",
  "projectType",
  "routeRules",
  "router",
  "runtimeConfig",
  "serverBuilder",
  "siteUrl",
  "snapshot",
  "video",
];

const warnedConfigKeys = new Set<string>();

/**
 * True when two strings differ by at most one inserted, deleted or replaced character. Shared with the media and config
 * diagnostics so a near-miss suggestion is computed the same way everywhere.
 * @internal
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
 * @internal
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

/**
 * Refuses a value that is not one of the accepted ones, naming the field, the value and the set.
 *
 * Absent means absent: `undefined` and `null` (a JS config writes `null` for "unset") take the caller's default. Every
 * other value is a decision the project made, and a decision the build cannot act on stops it. An empty string and a
 * number are decisions too - `gambling: ""` used to be read as "not set" by the rules and left the verdict at allowed,
 * and `gambling: 123` crashed the rule with `toUpperCase is not a function` - so they are refused here rather than
 * passed through to whatever reads them next.
 * @internal
 */
export function assertOneOf<T extends string>(value: unknown, accepted: readonly T[], field: string): void {
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value === "string" && accepted.includes(value as T)) {
    return;
  }
  const shown = typeof value === "string" ? JSON.stringify(value) : String(value);
  throw new Error(
    `[resux] Unsupported ${field} ${shown}. Resux supports ${accepted.map((entry) => `"${entry}"`).join(", ")}.`,
  );
}

/**
 * Reads a value that has a fixed accepted set, or the fallback when the field is absent. The value returned is the one
 * that was validated, so a consumer can never act on a raw value the reader never saw.
 * @internal
 */
export function readOneOf<T extends string>(
  value: unknown,
  accepted: readonly T[],
  field: string,
  fallback: T,
): T {
  assertOneOf(value, accepted, field);
  return value === undefined || value === null ? fallback : (value as T);
}

function readSupportedValue(
  value: unknown,
  supported: readonly string[],
  field: string,
  fallback: string,
): string {
  return readOneOf(value, supported, field, fallback);
}

export function resolveResuxConfig(
  input: Record<string, unknown>,
  options: { deferUnknownKeyWarning?: boolean } = {},
): ResuxResolvedConfig {
  if (options.deferUnknownKeyWarning !== true) {
    warnOnUnknownConfigKeys(input);
  }
  const base = { ...input } as ResuxResolvedConfig;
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
