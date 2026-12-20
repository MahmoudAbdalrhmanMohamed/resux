import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createI18nHeadEntry } from "../src/i18n/index.js";
import { scanAiDelivery } from "../src/geo/delivery.js";
import seoModule from "../src/seo/index.js";

// With `resux:i18n` configured, three files describe the same site: the sitemap's hreflang alternates, the canonical and
// alternate links a page carries in its head, and the routes the AI delivery report names. Nothing checked that they
// agree, so a change to one could quietly leave the other two describing a different set of URLs.

const SITE = "https://example.com";
const i18n = {
  defaultLocale: "en",
  fallbackLocale: "en",
  strategy: "prefix_except_default",
  locales: [
    { code: "en", name: "English", dir: "ltr" },
    { code: "ar", name: "Arabic", dir: "rtl" },
  ],
  messages: { en: {}, ar: {} },
};

function installI18nApp(route: string): void {
  const provides: Record<string, unknown> = {};
  (globalThis as Record<string, unknown>).__RESUX_APP__ = {
    provides,
    provide(key: string, value: unknown) {
      provides[key] = value;
    },
    route: { path: route, params: {}, query: {} },
    $config: { public: { i18n } },
  };
}

async function sitemapFor(routes: string[]): Promise<string> {
  const buildDir = await mkdtemp(path.join(os.tmpdir(), "resux-i18n-index-"));
  try {
    const hooks = new Map<string, (payload: unknown) => unknown>();
    const context = {
      buildDir,
      options: { i18n },
      hook(name: string, handler: (payload: unknown) => unknown) {
        hooks.set(name, handler);
      },
      addCss() {},
      addHead() {},
    };
    await seoModule.setup({ ...seoModule.defaults, siteUrl: SITE, lastmod: "2026-12-19" }, context as never);
    await hooks.get("pages:resolved")?.({ pages: routes.map((route) => ({ id: route, path: route })) });
    const { readFile } = await import("node:fs/promises");
    return await readFile(path.join(buildDir, "public", "sitemap.xml"), "utf8");
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}

describe("sitemap and page head describe the same localized URLs", () => {
  it("gives every page the same alternates in the sitemap and in its head", async () => {
    const sitemap = await sitemapFor(["/about", "/ar/about"]);

    installI18nApp("/ar/about");
    const head = createI18nHeadEntry("/ar/about", SITE);

    const headAlternates = head.link
      .filter((link) => link.rel === "alternate" && link.hreflang !== "x-default")
      .map((link) => `${link.hreflang} ${link.href}`)
      .sort();
    // Each URL of a translated page carries the whole set, itself included, so the same pair appears once per URL.
    const sitemapAlternates = [...new Set([...sitemap.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)]
      .map((match) => `${match[1]} ${match[2]}`))].sort();

    expect(sitemapAlternates).toEqual(headAlternates);

    const urls = sitemap.match(/<url>[\s\S]*?<\/url>/g) ?? [];
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect([...url.matchAll(/hreflang="([^"]+)"/g)].map((match) => match[1]).sort()).toEqual(["ar", "en"]);
    }
  });

  it("lists the same localized URLs the head calls canonical", async () => {
    const sitemap = await sitemapFor(["/about", "/ar/about"]);
    const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]).sort();

    const canonicals = ["/about", "/ar/about"].map((route) => {
      installI18nApp(route);
      return createI18nHeadEntry(route, SITE).link.find((link) => link.rel === "canonical")?.href;
    }).sort();

    expect(sitemapUrls).toEqual(canonicals);
  });
});

describe("delivery report routes under i18n", () => {
  it("names a localized page by its localized route, not the default-locale one", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "resux-i18n-report-"));
    try {
      await mkdir(path.join(dir, "ar", "about"), { recursive: true });
      await writeFile(path.join(dir, "index.html"), "<html><body><main>Home</main></body></html>", "utf8");
      await writeFile(path.join(dir, "ar", "index.html"), "<html><body><main>الرئيسية</main></body></html>", "utf8");
      await writeFile(path.join(dir, "ar", "about", "index.html"), "<html><body><main>من نحن</main></body></html>", "utf8");
      const report = await scanAiDelivery(dir);
      expect(report.rows.map((row) => row.route).sort()).toEqual(["/", "/ar", "/ar/about"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
