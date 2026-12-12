import type { IconMode } from "./types.js";

export const DEFAULT_ICON_API_PROVIDER = "https://api.iconify.design";
export const DEFAULT_ICON_SIZE = "1.25rem";
export const DEFAULT_ICON_MODE: IconMode = "svg";
export const DEFAULT_ICON_COMPONENT = "Icon";
export const DEFAULT_CUSTOM_COLLECTIONS_DIR = "assets/icons";

export const ICON_FETCH_TIMEOUT_MS = 10_000;
export const ICON_FETCH_MAX_BYTES = 256 * 1024;
export const ICON_FETCH_CACHE_MAX_ENTRIES = 256;
export const ICON_FETCH_MAX_IN_FLIGHT = 32;
export const ICON_FETCH_QUEUE_MAX_ENTRIES = 512;

export const DEFAULT_FALLBACK_SVG_PATH =
  "M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2S2 6.477 2 12s4.477 10 10 10zm0-2a8 8 0 1 1 0-16 8 8 0 0 1 0 16z";
export const DEFAULT_FALLBACK_VIEWBOX = "0 0 24 24";

/**
 * The CSS length an icon's `size` prop becomes. `docs/components/icon.md` promises that a numeric value becomes
 * pixels, and a template's `size="24"` arrives as the string "24", so a unitless number is turned into `px` either
 * way. A value that already carries a unit (`2rem`, `1.5em`, `24px`, `var(--icon-size)`) is used as written.
 */
export function normalizeIconSize(value: unknown, fallback: string = DEFAULT_ICON_SIZE): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? `${value}px` : fallback;
  }
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return fallback;
  }
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) {
    return `${raw}px`;
  }
  return raw;
}

/** The tag names the framework renders as an icon without a user component: the built-ins plus the documented rename. */
export const ICON_COMPONENT_TAGS = ["ResuxIcon", "Icon", "NuxtIcon"] as const;

/**
 * Whether a template tag is an icon component. The icons module's documented `component` option renames the component
 * (component: "RxIcon"), and that name has to be recognised here or the page answers 500 "Unknown component <RxIcon>".
 */
export function isIconComponentTag(tag: string, configuredComponent?: string | null): boolean {
  if ((ICON_COMPONENT_TAGS as readonly string[]).includes(tag)) {
    return true;
  }
  return typeof configuredComponent === "string" && configuredComponent.length > 0 && tag === configuredComponent;
}
