import { trimTrailingSlashes } from "../core/text.js";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { defineResuxModule, type ResuxModuleContext } from "../runtime/index.js";
import { normalizeI18nRuntimeConfig, resolveI18nRoute } from "../i18n/shared.js";
import { DEFAULT_INDEXABILITY_EXCLUDE, DEFAULT_INDEXABILITY_INCLUDE } from "../core/indexability.js";
import { claimRobotsWriter, readRobotsGroups } from "./robots-registry.js";
import {
  buildRobotsTxt,
  buildSitemapXml,
  resolveSitemapPaths,
  type RobotsOptions,
  type SitemapEntry,
  type SitemapOptions,
} from "./sitemap.js";

export interface ResuxSeoModuleOptions {
  /** Absolute origin of the site, for example `https://example.com`. Without it neither file is written. */
  siteUrl?: string;
  /** Write `sitemap.xml`. Defaults to true when `siteUrl` is set. */
  sitemap?: boolean;
  /** Write `robots.txt`. Defaults to true when `siteUrl` is set. */
  robots?: boolean;
  include?: string[];
  exclude?: string[];
  /** URLs of pages the compiler cannot enumerate, such as `/blog/[slug]` entries. */
  routes?: string[];
  /** ISO date written as `lastmod` on every URL, or `false` for none. Defaults to the build date. */
  lastmod?: string | false;
  disallow?: string[];
  allow?: string[];
}

const pageRecords = (pages: Array<Record<string, unknown>>): Array<{ id: string; path: string }> =>
  pages
    .map((page) => ({
      id: typeof page.id === "string" ? page.id : "",
      path: typeof page.path === "string" ? page.path : "",
    }))
    .filter((page) => page.path.length > 0);

const isEnabled = (value: boolean | undefined, siteUrl: string): boolean =>
  value === undefined ? siteUrl.length > 0 : value;

/**
 * Sitemap entries: the kept paths, each with the alternates of the same page in the other locales when the app
 * configures `resux:i18n`. Locale variants are grouped by the path they share once the locale prefix is removed.
 */
function buildEntries(
  pages: Array<{ id: string; path: string }>,
  options: SitemapOptions,
  i18n: ReturnType<typeof normalizeI18nRuntimeConfig>,
): SitemapEntry[] {
  const kept = new Set(resolveSitemapPaths(pages.map((page) => page.path), options));
  const origin = trimTrailingSlashes(options.siteUrl.trim());
  const variantsByBase = new Map<string, Array<{ path: string; locale: string }>>();
  if (i18n) {
    for (const route of kept) {
      const resolved = resolveI18nRoute(route, i18n);
      const list = variantsByBase.get(resolved.basePath) ?? [];
      list.push({ path: route, locale: resolved.locale.code });
      variantsByBase.set(resolved.basePath, list);
    }
  }
  return [...kept].sort((left, right) => left.localeCompare(right)).map((route) => {
    const resolved = i18n ? resolveI18nRoute(route, i18n) : null;
    const variants = resolved ? variantsByBase.get(resolved.basePath) ?? [] : [];
    const alternates = variants.length > 1
      ? variants
        .map((variant) => ({
          hreflang: variant.locale,
          href: `${origin}${variant.path === "/" ? "/" : variant.path}`,
        }))
        .sort((left, right) => left.hreflang.localeCompare(right.hreflang))
      : [];
    return alternates.length > 0 ? { path: route, alternates } : { path: route };
  });
}

export default /* @__PURE__ */ defineResuxModule<ResuxSeoModuleOptions>({
  meta: { configKey: "seo" },
  defaults: {
    siteUrl: "",
    sitemap: undefined as boolean | undefined,
    robots: undefined as boolean | undefined,
    // The same lists llms.txt falls back to when it reads this config: one source for both files.
    include: [...DEFAULT_INDEXABILITY_INCLUDE],
    exclude: [...DEFAULT_INDEXABILITY_EXCLUDE],
    routes: [],
    lastmod: undefined as string | false | undefined,
    disallow: [],
    allow: [],
  },
  setup(options, resux: ResuxModuleContext) {
    const siteUrl = String(options.siteUrl ?? "").trim();
    if (!siteUrl) {
      return;
    }
    const sitemapEnabled = isEnabled(options.sitemap, siteUrl);
    const robotsEnabled = isEnabled(options.robots, siteUrl);
    if (!sitemapEnabled && !robotsEnabled) {
      return;
    }

    // Both files go into the build's generated public directory, which Nitro serves like `public/` on every target,
    // static included, because it is indexed at build time rather than after it.
    const publicDir = path.join(resux.buildDir, "public");
    mkdirSync(publicDir, { recursive: true });

    if (robotsEnabled) {
      // The single writer of robots.txt. Other modules (resux:geo) contribute groups through the registry.
      claimRobotsWriter(resux.buildDir);
    }

    const i18nConfig = normalizeI18nRuntimeConfig(
      (resux.options as Record<string, unknown> | undefined)?.i18n ?? null,
    );

    resux.hook("pages:resolved", async (payload) => {
      const pages = pageRecords(((payload as { pages?: Array<Record<string, unknown>> }).pages ?? []));
      const lastmod = options.lastmod === false
        ? false
        : typeof options.lastmod === "string"
          ? options.lastmod
          : new Date().toISOString().slice(0, 10);
      const sitemapOptions: SitemapOptions = {
        siteUrl,
        include: options.include,
        exclude: options.exclude,
        routes: options.routes,
        lastmod,
      };
      const robotsOptions: RobotsOptions = {
        siteUrl,
        disallow: options.disallow,
        allow: options.allow,
        sitemap: sitemapEnabled,
        groups: readRobotsGroups(resux.buildDir),
      };
      if (sitemapEnabled) {
        const entries = buildEntries(pages, sitemapOptions, i18nConfig);
        await writeFile(path.join(publicDir, "sitemap.xml"), buildSitemapXml(entries, sitemapOptions), "utf8");
      }
      if (robotsEnabled) {
        await writeFile(path.join(publicDir, "robots.txt"), buildRobotsTxt(robotsOptions), "utf8");
      }
    });
  },
});
