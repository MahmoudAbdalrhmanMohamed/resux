import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isRouteIndexable,
  keepIndexableRoutes,
  resolveIndexabilityOptions,
} from "../src/core/indexability.js";
import { resolveSitemapPaths } from "../src/seo/sitemap.js";

const siteUrl = "https://store.example";

// The store this came from: fifteen routes in the manifest, five of them pages worth indexing.
const storePages = [
  { path: "/" },
  { path: "/products" },
  { path: "/products/[slug]" },
  { path: "/about" },
  { path: "/blog" },
  { path: "/blog/[slug]" },
  { path: "/cart" },
  { path: "/checkout" },
  { path: "/account" },
  { path: "/lab/buttons" },
  { path: "/lab/forms" },
  { path: "/lab/tables" },
  { path: "/lab/charts" },
  { path: "/lab/typography" },
  { path: "/lab/motion" },
];
const storeExcluded = ["/cart", "/checkout", "/account", "/lab/**"];
const storeKept = ["/", "/about", "/blog", "/products"];

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()!();
  }
});

interface Harness {
  buildDir: string;
  handlers: Array<{ name: string; handler: (payload: unknown) => unknown }>;
  context: Record<string, unknown>;
}

async function harness(config: Record<string, unknown>): Promise<Harness> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-indexability-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const buildDir = path.join(root, "build");
  const handlers: Harness["handlers"] = [];
  const context = {
    rootDir: root,
    buildDir,
    options: config,
    hook(name: string, handler: (payload: unknown) => unknown) {
      handlers.push({ name, handler });
    },
    addHead() {},
    extendRuntimeConfig() {},
    addRouteRule() {},
    addCss() {},
    addComponent() {},
    addComponentsDir() {},
    addImports() {},
    addImportsDir() {},
    addPlugin() {},
    addRouteMiddleware() {},
    addServerHandler() {},
    addTemplate() {},
  };
  return { buildDir, handlers, context };
}

async function fire(handlers: Harness["handlers"], name: string, payload: unknown): Promise<void> {
  for (const entry of handlers.filter((item) => item.name === name)) {
    await entry.handler(payload);
  }
}

const pathsFromSitemap = (xml: string): string[] =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => new URL(match[1]!).pathname)
    .sort();

const pathsFromLlmsTxt = (file: string): string[] =>
  [...file.matchAll(/\((https?:\/\/[^)]+)\)/g)]
    .map((match) => new URL(match[1]!).pathname)
    .sort();

describe("the indexability rule", () => {
  it("reads seo.include and seo.exclude from the app config", () => {
    expect(resolveIndexabilityOptions({ seo: { include: ["/docs/**"], exclude: ["/private"] } })).toEqual({
      include: ["/docs/**"],
      exclude: ["/private"],
    });
  });

  it("falls back to the documented defaults when the project sets neither", () => {
    expect(resolveIndexabilityOptions({})).toEqual({ include: ["/**"], exclude: ["/404", "/500"] });
    expect(resolveIndexabilityOptions(undefined)).toEqual({ include: ["/**"], exclude: ["/404", "/500"] });
  });

  it("keeps an explicit empty exclude, which asks for nothing to be dropped", () => {
    expect(resolveIndexabilityOptions({ seo: { exclude: [] } }).exclude).toEqual([]);
    expect(isRouteIndexable("/404", resolveIndexabilityOptions({ seo: { exclude: [] } }))).toBe(true);
  });

  it("drops a dynamic route, which has no single URL to index", () => {
    expect(isRouteIndexable("/products/[slug]", {})).toBe(false);
    expect(isRouteIndexable("/blog/:slug", {})).toBe(false);
  });

  it("normalizes and sorts the kept routes", () => {
    expect(keepIndexableRoutes(["b", "/a", "/a"], {})).toEqual(["/a", "/b"]);
  });
});

describe("the sitemap and llms.txt agree about what the site is", () => {
  it("leaves the same routes out of both files", async () => {
    const seoModule = (await import("../src/seo/index.js")).default as any;
    const aeoModule = (await import("../src/aeo/index.js")).default as any;
    const config = { seo: { siteUrl, include: ["/**"], exclude: storeExcluded } };
    const { buildDir, handlers, context } = await harness(config);

    await seoModule.setup({ ...seoModule.defaults, siteUrl, exclude: storeExcluded }, context);
    await aeoModule.setup({ ...aeoModule.defaults, siteUrl, name: "Store" }, context);
    await fire(handlers, "pages:resolved", { pages: storePages });

    const sitemap = await readFile(path.join(buildDir, "public", "sitemap.xml"), "utf8");
    const llms = await readFile(path.join(buildDir, "public", "llms.txt"), "utf8");

    expect(pathsFromSitemap(sitemap)).toEqual(storeKept);
    expect(pathsFromLlmsTxt(llms)).toEqual(storeKept);
    // The two files are written from one rule, so this is what fails if they ever disagree again.
    expect(pathsFromLlmsTxt(llms)).toEqual(pathsFromSitemap(sitemap));
    for (const excluded of ["/cart", "/checkout", "/account", "/lab/buttons"]) {
      expect(sitemap).not.toContain(`<loc>${siteUrl}${excluded}</loc>`);
      expect(llms).not.toContain(`](${siteUrl}${excluded})`);
    }
    // A dynamic route is not a link either file can give.
    expect(llms).not.toContain("[slug]");
  });

  it("keeps llms-full.txt off the same routes", async () => {
    const aeoModule = (await import("../src/aeo/index.js")).default as any;
    const config = { seo: { siteUrl, exclude: storeExcluded } };
    const { handlers, context } = await harness(config);
    await aeoModule.setup({ ...aeoModule.defaults, siteUrl, name: "Store" }, context);
    await fire(handlers, "pages:resolved", { pages: storePages });
    const routes: Array<{ route: string }> = [];
    await fire(handlers, "nitro:handlers", { handlers: routes });
    expect(routes.map((entry) => entry.route)).toContain("/llms-full.txt");
    const generated = await readFile(
      path.join(path.dirname(context.buildDir as string), ".resux-nitro", "modules", "aeo-llms-full.mjs"),
      "utf8",
    );
    expect(generated).toContain('"/about"');
    for (const excluded of ["/cart", "/checkout", "/account", "/lab/buttons"]) {
      expect(generated).not.toContain(`"${excluded}"`);
    }
  });

  it("follows a config that excludes nothing, in both files", async () => {
    const seoModule = (await import("../src/seo/index.js")).default as any;
    const aeoModule = (await import("../src/aeo/index.js")).default as any;
    const config = { seo: { siteUrl, exclude: [] } };
    const { buildDir, handlers, context } = await harness(config);
    await seoModule.setup({ ...seoModule.defaults, siteUrl, exclude: [] }, context);
    await aeoModule.setup({ ...aeoModule.defaults, siteUrl, name: "Store" }, context);
    await fire(handlers, "pages:resolved", { pages: storePages });
    const sitemap = pathsFromSitemap(await readFile(path.join(buildDir, "public", "sitemap.xml"), "utf8"));
    const llms = pathsFromLlmsTxt(await readFile(path.join(buildDir, "public", "llms.txt"), "utf8"));
    expect(llms).toEqual(sitemap);
    expect(llms).toContain("/cart");
  });

  it("matches what the sitemap keeps when the project only sets include", () => {
    const include = ["/products/**", "/about"];
    const indexability = resolveIndexabilityOptions({ seo: { include, exclude: [] } });
    const sitemapPaths = resolveSitemapPaths(storePages.map((page) => page.path), { siteUrl, include, exclude: [] });
    const llmsPaths = keepIndexableRoutes(storePages.map((page) => page.path), indexability);
    expect(llmsPaths).toEqual(sitemapPaths);
  });
});
