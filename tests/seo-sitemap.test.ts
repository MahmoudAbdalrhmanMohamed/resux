import { describe, expect, it } from "vitest";
import { buildRobotsTxt, buildSitemapXml, matchesRoutePattern, resolveSitemapPaths } from "../src/seo/sitemap.js";

const options = { siteUrl: "https://example.com" };

describe("matchesRoutePattern", () => {
  it("matches exact paths and prefix wildcards", () => {
    expect(matchesRoutePattern("/blog", "/blog")).toBe(true);
    expect(matchesRoutePattern("/blog/post", "/blog/**")).toBe(true);
    expect(matchesRoutePattern("/blog/post/deep", "/blog/**")).toBe(true);
    expect(matchesRoutePattern("/blog", "/blog/**")).toBe(true);
    expect(matchesRoutePattern("/blogroll", "/blog/**")).toBe(false);
  });

  it("keeps a single star inside one segment", () => {
    expect(matchesRoutePattern("/docs/intro", "/docs/*")).toBe(true);
    expect(matchesRoutePattern("/docs/a/b", "/docs/*")).toBe(false);
  });

  it("matches everything with the catch-all", () => {
    expect(matchesRoutePattern("/", "/**")).toBe(true);
    expect(matchesRoutePattern("/a/b/c", "/**")).toBe(true);
  });
});

describe("resolveSitemapPaths", () => {
  const routes = ["/", "/blog", "/blog/post", "/docs", "/admin", "/404", "/500", "/blog/[slug]"];

  it("keeps compiled routes and drops the error pages by default", () => {
    expect(resolveSitemapPaths(routes, { ...options, exclude: ["/404", "/500"] })).toEqual([
      "/",
      "/admin",
      "/blog",
      "/blog/post",
      "/docs",
    ]);
  });

  it("skips dynamic routes because their URLs are not known at build time", () => {
    expect(resolveSitemapPaths(["/blog/[slug]", "/blog"], options)).toEqual(["/blog"]);
  });

  it("adds explicit routes for the pages the compiler cannot enumerate", () => {
    expect(resolveSitemapPaths(["/blog"], { ...options, routes: ["/blog/one", "/blog/two"] })).toEqual([
      "/blog",
      "/blog/one",
      "/blog/two",
    ]);
  });

  it("applies include then exclude", () => {
    expect(resolveSitemapPaths(routes, { ...options, include: ["/blog/**"], exclude: ["/blog/post"] })).toEqual([
      "/blog",
    ]);
  });

  it("deduplicates, sorts and normalizes paths", () => {
    expect(resolveSitemapPaths(["/b", "a", "/b", "/a"], options)).toEqual(["/a", "/b"]);
  });
});

describe("buildSitemapXml", () => {
  it("writes absolute URLs with the sitemap namespace", () => {
    const xml = buildSitemapXml(["/", "/blog"], options);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("<loc>https://example.com/</loc>");
    expect(xml).toContain("<loc>https://example.com/blog</loc>");
  });

  it("normalizes a trailing slash on the origin and writes lastmod only when given", () => {
    expect(buildSitemapXml(["/x"], { siteUrl: "https://example.com/" })).toContain("<loc>https://example.com/x</loc>");
    expect(buildSitemapXml(["/x"], { siteUrl: "https://example.com/" })).not.toContain("lastmod");
    expect(buildSitemapXml(["/x"], { ...options, lastmod: "2026-12-05" })).toContain("<lastmod>2026-12-05</lastmod>");
    expect(buildSitemapXml(["/x"], { ...options, lastmod: false })).not.toContain("lastmod");
  });

  it("escapes XML in the URL", () => {
    expect(buildSitemapXml(["/search"], { siteUrl: "https://example.com/?a=1&b=2" })).toContain("a=1&amp;b=2");
  });
});

describe("buildRobotsTxt", () => {
  it("allows everything and points at the sitemap", () => {
    const robots = buildRobotsTxt(options);
    expect(robots).toBe("User-agent: *\n\nSitemap: https://example.com/sitemap.xml\n");
  });

  it("writes allow and disallow lines", () => {
    const robots = buildRobotsTxt({ ...options, allow: ["/blog"], disallow: ["/admin", "/api"] });
    expect(robots).toContain("Allow: /blog");
    expect(robots).toContain("Disallow: /admin");
    expect(robots).toContain("Disallow: /api");
  });

  it("omits the sitemap line when the sitemap is off", () => {
    expect(buildRobotsTxt({ ...options, sitemap: false })).not.toContain("Sitemap:");
  });
});

describe("hreflang alternates", () => {
  it("lists every locale of a page on each of its URLs, itself included", () => {
    const xml = buildSitemapXml([
      { path: "/about", alternates: [
        { hreflang: "ar", href: "https://example.com/ar/about" },
        { hreflang: "en", href: "https://example.com/about" },
      ] },
      "/plain",
    ], options);
    expect(xml).toContain('xmlns:xhtml="http://www.w3.org/1999/xhtml"');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="ar" href="https://example.com/ar/about"/>');
    expect(xml).toContain('<xhtml:link rel="alternate" hreflang="en" href="https://example.com/about"/>');
    expect(xml).toContain("  <url><loc>https://example.com/plain</loc></url>");
  });

  it("keeps the plain urlset namespace when nothing is translated", () => {
    expect(buildSitemapXml(["/a"], options)).not.toContain("xhtml");
  });
});

describe("resux:seo module wiring", () => {
  const makeContext = (options: Record<string, unknown>, buildDir: string) => {
    const hooks = new Map<string, (payload: unknown) => unknown>();
    const context = {
      rootDir: buildDir,
      buildDir,
      options,
      hook(name: string, handler: (payload: unknown) => unknown) {
        hooks.set(name, handler);
      },
    };
    return { hooks, context };
  };

  it("writes both files into a registered public asset directory", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const seoModule = (await import("../src/seo/index.js")).default as any;
    const buildDir = await mkdtemp(path.join(os.tmpdir(), "resux-seo-build-"));
    try {
      const { hooks, context } = makeContext({}, buildDir);
      await seoModule.setup({ ...seoModule.defaults, siteUrl: "https://example.com", lastmod: "2026-12-05" }, context);
      await hooks.get("pages:resolved")!({
        pages: [
          { id: "r0", path: "/" },
          { id: "r1", path: "/blog" },
          { id: "r2", path: "/404" },
          { id: "r3", path: "/blog/[slug]" },
        ],
      });
      const dir = path.join(buildDir, "public");
      const sitemap = await readFile(path.join(dir, "sitemap.xml"), "utf8");
      const robots = await readFile(path.join(dir, "robots.txt"), "utf8");
      expect(sitemap).toContain("<loc>https://example.com/</loc>");
      expect(sitemap).toContain("<loc>https://example.com/blog</loc>");
      expect(sitemap).not.toContain("/404");
      expect(sitemap).not.toContain("[slug]");
      expect(sitemap).toContain("<lastmod>2026-12-05</lastmod>");
      expect(robots).toContain("Sitemap: https://example.com/sitemap.xml");
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  });

  it("groups the locale variants of one page into alternates", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const seoModule = (await import("../src/seo/index.js")).default as any;
    const buildDir = await mkdtemp(path.join(os.tmpdir(), "resux-seo-i18n-"));
    try {
      const { hooks, context } = makeContext(
        { i18n: { defaultLocale: "en", locales: [{ code: "en" }, { code: "ar" }], strategy: "prefix_except_default" } },
        buildDir,
      );
      await seoModule.setup({ ...seoModule.defaults, siteUrl: "https://example.com", lastmod: "2026-12-05" }, context);
      await hooks.get("pages:resolved")!({
        pages: [
          { id: "p-about", path: "/about" },
          { id: "p-about", path: "/ar/about" },
          { id: "p-blog", path: "/blog" },
          { id: "p-blog", path: "/ar/blog" },
        ],
      });
      const sitemap = await readFile(path.join(buildDir, "public", "sitemap.xml"), "utf8");
      expect(sitemap).toContain('<xhtml:link rel="alternate" hreflang="ar" href="https://example.com/ar/about"/>');
      expect(sitemap).toContain('<xhtml:link rel="alternate" hreflang="en" href="https://example.com/about"/>');
      expect(sitemap).toContain('<xhtml:link rel="alternate" hreflang="ar" href="https://example.com/ar/blog"/>');
      expect(sitemap.match(/<url>/g)!.length).toBe(4);
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  });

  it("writes nothing without a siteUrl", async () => {
    const seoModule = (await import("../src/seo/index.js")).default as any;
    const hooks = new Map<string, unknown>();
    await seoModule.setup({ ...seoModule.defaults }, { hook: (name: string, handler: unknown) => hooks.set(name, handler) });
    expect(hooks.size).toBe(0);
  });
});
