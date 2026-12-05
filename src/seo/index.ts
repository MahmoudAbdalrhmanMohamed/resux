import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  defineResuxModule,
  type ResuxModuleContext,
} from "../runtime/index.js";
import { buildRobotsTxt, buildSitemapXml, resolveSitemapPaths, type RobotsOptions, type SitemapOptions } from "./sitemap.js";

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

const pagePaths = (pages: Array<Record<string, unknown>>): string[] =>
  pages
    .map((page) => (typeof page.path === "string" ? page.path : ""))
    .filter((value): value is string => value.length > 0);

const isEnabled = (value: boolean | undefined, siteUrl: string): boolean =>
  value === undefined ? siteUrl.length > 0 : value;

export default /* @__PURE__ */ defineResuxModule<ResuxSeoModuleOptions>({
  defaults: {
    siteUrl: "",
    sitemap: undefined as boolean | undefined,
    robots: undefined as boolean | undefined,
    include: ["/**"],
    exclude: ["/404", "/500"],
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

    let routes: string[] = [];

    resux.hook("pages:resolved", (payload) => {
      const pages = (payload as { pages?: Array<Record<string, unknown>> }).pages ?? [];
      routes = pagePaths(pages);
    });

    resux.hook("nitro:build:public-assets", async (payload) => {
      const publicDir = String((payload as { publicDir?: string }).publicDir ?? "");
      if (!publicDir) {
        return;
      }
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
      };

      await mkdir(publicDir, { recursive: true });
      if (sitemapEnabled) {
        const paths = resolveSitemapPaths(routes, sitemapOptions);
        await writeFile(path.join(publicDir, "sitemap.xml"), buildSitemapXml(paths, sitemapOptions), "utf8");
      }
      if (robotsEnabled) {
        await writeFile(path.join(publicDir, "robots.txt"), buildRobotsTxt(robotsOptions), "utf8");
      }
    });
  },
});
