import { trimTrailingSlashes } from "../core/text.js";
/**
 * Sitemap and robots.txt text for a Resux app, built from the routes the compiler already knows.
 *
 * Everything here is a pure function over strings so the output can be tested without a build. The module in
 * `./index.ts` collects the routes and writes the two files into the public assets of the build.
 */

import type { RobotsGroup } from "./robots-registry.js";

export interface SitemapOptions {
  /** Absolute origin of the site, for example `https://example.com`. Required to write absolute URLs. */
  siteUrl: string;
  /** Routes to keep. `/**` and `*` work as they do in route rules. Defaults to every route. */
  include?: string[];
  /** Routes to drop, checked after `include`. */
  exclude?: string[];
  /** Extra URLs for pages the compiler cannot enumerate, such as `/blog/[slug]` entries. */
  routes?: string[];
  /** `lastmod` for every URL: an ISO date, or `false` to leave it out. */
  lastmod?: string | false;
}

/** One `hreflang` alternate of a page: the language code and the absolute URL. */
export interface SitemapAlternate {
  hreflang: string;
  href: string;
}

/** A sitemap entry: a path, with the alternates of the same page in other locales when the app has them. */
export interface SitemapEntry {
  path: string;
  alternates?: SitemapAlternate[];
}

export interface RobotsOptions {
  siteUrl: string;
  /** Paths to disallow for every crawler. */
  disallow?: string[];
  /** Paths to allow for every crawler. */
  allow?: string[];
  /** Write the `Sitemap:` line. */
  sitemap?: boolean;
  /** Extra per-crawler groups from other modules, written after the `*` group. */
  groups?: RobotsGroup[];
}

const normalizeOrigin = (siteUrl: string): string => trimTrailingSlashes(siteUrl.trim());

const normalizePath = (route: string): string => {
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
  const target = normalizePath(path);
  const normalized = normalizePath(pattern);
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

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

/**
 * The URLs of the sitemap: compiled routes plus the explicit ones, minus the excluded, without duplicates, sorted.
 * A dynamic route such as `/blog/[slug]` is skipped because its URL is not known at build time; list the real URLs
 * in `routes` instead.
 */
export function resolveSitemapPaths(routes: string[], options: SitemapOptions): string[] {
  const include = options.include?.length ? options.include : ["/**"];
  const exclude = options.exclude ?? [];
  const known = [...routes, ...(options.routes ?? [])]
    .map(normalizePath)
    .filter((route) => !route.includes("[") && !route.includes(":"))
    .filter((route) => include.some((pattern) => matchesRoutePattern(route, pattern)))
    .filter((route) => !exclude.some((pattern) => matchesRoutePattern(route, pattern)));
  return [...new Set(known)].sort((left, right) => left.localeCompare(right));
}

const absoluteUrl = (origin: string, route: string): string => `${origin}${route === "/" ? "/" : route}`;

/**
 * A sitemap for the given paths. `lastmod` is written only when it is a date string. An entry that carries
 * alternates gets one `<xhtml:link rel="alternate">` per language, itself included, which is what search engines
 * expect for a translated page.
 */
export function buildSitemapXml(entries: Array<string | SitemapEntry>, options: SitemapOptions): string {
  const origin = normalizeOrigin(options.siteUrl);
  const lastmod = typeof options.lastmod === "string" && options.lastmod.trim() ? options.lastmod.trim() : "";
  const normalized: SitemapEntry[] = entries.map((entry) => (typeof entry === "string" ? { path: entry } : entry));
  const hasAlternates = normalized.some((entry) => entry.alternates && entry.alternates.length > 0);
  const urls = normalized.map((entry) => {
    const loc = escapeXml(absoluteUrl(origin, entry.path));
    const parts = [`<loc>${loc}</loc>`];
    if (lastmod) {
      parts.push(`<lastmod>${escapeXml(lastmod)}</lastmod>`);
    }
    for (const alternate of entry.alternates ?? []) {
      parts.push(
        `<xhtml:link rel="alternate" hreflang="${escapeXml(alternate.hreflang)}" href="${escapeXml(alternate.href)}"/>`,
      );
    }
    return `  <url>${parts.join("")}</url>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    hasAlternates
      ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'
      : '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

/** robots.txt with the sitemap line and optional per-crawler paths. */
export function buildRobotsTxt(options: RobotsOptions): string {
  const lines = ["User-agent: *"];
  for (const path of options.allow ?? []) {
    lines.push(`Allow: ${normalizePath(path)}`);
  }
  for (const path of options.disallow ?? []) {
    lines.push(`Disallow: ${normalizePath(path)}`);
  }
  for (const group of options.groups ?? []) {
    lines.push("", `User-agent: ${group.userAgent}`);
    for (const path of group.allow ?? []) {
      lines.push(`Allow: ${normalizePath(path)}`);
    }
    for (const path of group.disallow ?? []) {
      lines.push(`Disallow: ${normalizePath(path)}`);
    }
  }
  if (options.sitemap !== false) {
    lines.push("", `Sitemap: ${normalizeOrigin(options.siteUrl)}/sitemap.xml`);
  }
  return `${lines.join("\n")}\n`;
}
