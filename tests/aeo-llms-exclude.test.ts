import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// llms.txt is an index of the site, and it listed every route in the manifest while the sitemap dropped the ones the
// site excludes. On the store that made 10 of 15 entries pages that are kept out of the sitemap and disallowed in
// robots.txt, so two files the framework generates disagreed about what the site is. The module now takes the same
// include/exclude patterns, matched by the sitemap's own matcher.
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

const PAGES = [
  { id: "r0", path: "/" },
  { id: "r1", path: "/about" },
  { id: "r2", path: "/cart" },
  { id: "r3", path: "/checkout" },
  { id: "r4", path: "/lab/type" },
  { id: "r5", path: "/blog/[slug]" },
];

async function llmsTxt(options: Record<string, unknown>): Promise<string> {
  const buildDir = await mkdtemp(path.join(os.tmpdir(), "resux-aeo-llms-"));
  roots.push(buildDir);
  const hooks = new Map<string, (payload: unknown) => unknown>();
  const context = {
    rootDir: buildDir,
    buildDir,
    options,
    addHead() {},
    extendRuntimeConfig() {},
    hook(name: string, handler: (payload: unknown) => unknown) {
      hooks.set(name, handler);
    },
  };
  const aeoModule = (await import("../src/aeo/index.js")).default as any;
  await aeoModule.setup(
    { ...aeoModule.defaults, siteUrl: "https://example.com", llmsFullTxt: false, ...options },
    context,
  );
  await hooks.get("pages:resolved")!({ pages: PAGES });
  return readFile(path.join(buildDir, "public", "llms.txt"), "utf8");
}

describe("aeo llms.txt honours the site's exclusions", () => {
  it("lists every route when nothing is excluded, which is the defect", async () => {
    const text = await llmsTxt({});
    expect(text).toContain("https://example.com/cart");
    expect(text).toContain("https://example.com/checkout");
    expect(text).toContain("https://example.com/lab/type");
  });

  it("drops the routes the sitemap excludes and keeps the rest", async () => {
    const text = await llmsTxt({ exclude: ["/cart", "/checkout", "/lab/**"] });
    expect(text).not.toContain("https://example.com/cart");
    expect(text).not.toContain("https://example.com/checkout");
    expect(text).not.toContain("https://example.com/lab/type");
    expect(text).toContain("https://example.com/about");
    expect(text).toContain("https://example.com/");
  });

  it("matches include with the sitemap's own predicate", async () => {
    const text = await llmsTxt({ include: ["/about"] });
    expect(text).toContain("https://example.com/about");
    expect(text).not.toContain("https://example.com/cart");
    expect(text).not.toContain("https://example.com/checkout");
  });
});
