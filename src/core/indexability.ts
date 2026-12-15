import { trimTrailingSlashes } from "./text.js";

/**
 * Which routes a site asks to be indexed: the one rule every generated index file is built from.
 *
 * `sitemap.xml` has always honoured `seo.include` and `seo.exclude`. `llms.txt` listed every route in the manifest, so
 * one build could ship a sitemap that leaves out `/cart`, `/checkout` and `/account` and an `llms.txt` that lists them
 * all: two files the framework writes itself, disagreeing about what the site is. The rule lives here so both are built
 * from the same source and cannot drift apart again.
 */

export interface IndexabilityOptions {
  /** Routes to keep. `/**` and `*` work as they do in route rules. An empty list keeps every route. */
  include?: string[];
  /** Routes to drop, checked after `include`. An explicit empty list drops nothing. */
  exclude?: string[];
}

export const DEFAULT_INDEXABILITY_INCLUDE: readonly string[] = ["/**"];
export const DEFAULT_INDEXABILITY_EXCLUDE: readonly string[] = ["/404", "/500"];

export const normalizeIndexPath = (route: string): string => {
  const trimmed = route.trim();
  if (!trimmed) {
    return "/";
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

/**
 * Same shape as a route rule pattern: `**` spans segments, `*` stays inside one. A pattern that ends in `/**` also
 * matches the prefix itself, so `/blog/**` covers `/blog` and `/blog/post`.
 */
export function matchesRoutePattern(path: string, pattern: string): boolean {
  const target = normalizeIndexPath(path);
  const normalized = normalizeIndexPath(pattern);
  if (normalized.endsWith("/**")) {
    const base = normalized.slice(0, -3);
    if (!base || base === "/") {
      return true;
    }
    return target === base || target.startsWith(`${base}/`);
  }
  const source = `^${normalized
    .split("**")
    .map((part) => part.split("*").map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
    .join(".*")}$`;
  return new RegExp(source).test(target);
}

const stringList = (value: unknown): string[] | null =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean)
    : null;

/**
 * The indexability rule a project configured, read from `seo` in the resolved app config so the sitemap and `llms.txt`
 * are answering from the same list. A project that sets `exclude` explicitly keeps it, including an empty one; a project
 * that sets nothing gets the defaults the seo module documents.
 */
export function resolveIndexabilityOptions(config: unknown): { include: string[]; exclude: string[] } {
  const record = config && typeof config === "object" && !Array.isArray(config) ? config as Record<string, unknown> : {};
  const seo = record.seo && typeof record.seo === "object" && !Array.isArray(record.seo)
    ? record.seo as Record<string, unknown>
    : {};
  return {
    include: stringList(seo.include) ?? [...DEFAULT_INDEXABILITY_INCLUDE],
    exclude: stringList(seo.exclude) ?? [...DEFAULT_INDEXABILITY_EXCLUDE],
  };
}

/**
 * Whether a route belongs in a file that tells a reader what the site is. A dynamic route such as `/blog/[slug]` has no
 * single URL, so it is never indexable as written.
 */
export function isRouteIndexable(route: string, options: IndexabilityOptions = {}): boolean {
  const target = normalizeIndexPath(route);
  if (target.includes("[") || target.includes(":")) {
    return false;
  }
  const include = options.include?.length ? options.include : DEFAULT_INDEXABILITY_INCLUDE;
  const exclude = options.exclude ?? [];
  return include.some((pattern) => matchesRoutePattern(target, pattern))
    && !exclude.some((pattern) => matchesRoutePattern(target, pattern));
}

/** The indexable routes of a list, normalized, without duplicates, sorted: what both index files list. */
export function keepIndexableRoutes(routes: string[], options: IndexabilityOptions = {}): string[] {
  const kept = routes.map(normalizeIndexPath).filter((route) => isRouteIndexable(route, options));
  return [...new Set(kept)].sort((left, right) => left.localeCompare(right));
}

/** The absolute URL of a route on the site. */
export const absoluteRouteUrl = (origin: string, route: string): string =>
  `${trimTrailingSlashes(origin.trim())}${route === "/" ? "/" : route}`;
