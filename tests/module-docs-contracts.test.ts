import { afterEach, describe, expect, it } from "vitest";
import { analyzeHtml, formatAiDeliveryReport, scanAiDelivery } from "../src/geo/delivery.js";
import { buildRobotsTxt, buildSitemapXml } from "../src/seo/sitemap.js";
import seoModule from "../src/seo/index.js";
import { createThemeScript, resolveThemeConfig } from "../src/theme/index.js";
import { useResuxImage } from "../src/runtime/index.js";

// Documented module behaviour that no test pinned: the delivery report's exact table, the sitemap's default lastmod,
// robots.txt line order, the theme script's two switches, and the image builder's explicit disabling values. Each case
// asserts what the documentation says a reader gets, not what the code happens to emit today.

afterEach(() => {
  delete (globalThis as { __RESUX_APP__?: unknown }).__RESUX_APP__;
});

describe("geo delivery report text", () => {
  it("writes the documented table header and one row per page", () => {
    const report = formatAiDeliveryReport({
      rows: [analyzeHtml("/", "<main>Hello world</main>"), analyzeHtml("/dashboard", "<body><div id=app></div></body>")],
      empty: 1,
    });
    const [header] = report.split("\n");
    expect(header).toMatch(/route\s+bytes\s+words\s+content\s+json-ld/);
    expect(report).toContain("/dashboard");
  });

  it("says how many pages a crawler without JavaScript sees empty", () => {
    const report = formatAiDeliveryReport({
      rows: [analyzeHtml("/", "<main>Hello world</main>"), analyzeHtml("/dashboard", "<body><div id=app></div></body>")],
      empty: 1,
    });
    expect(report).toContain("1 of 2 page(s) have no text in their HTML");
    expect(formatAiDeliveryReport({ rows: [analyzeHtml("/", "<main>Hi</main>")], empty: 0 })).toContain(
      "1 page(s), all carry text in their HTML.",
    );
  });

  it("says there is no build-time HTML on a target that renders per request", async () => {
    // Built the way the product builds it, so this asserts the sentence the scan writes rather than a copy of it. The
    // sentence names the directory inside the project, never the temp directory it happened to run in: the same words
    // have to come out on Windows, where an absolute path carries backslashes.
    const { mkdtemp, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-ai-delivery-"));
    const missing = path.join(root, ".output", "public");
    try {
      const report = await scanAiDelivery(missing, root);
      const said = formatAiDeliveryReport(report);
      expect(said).toContain(
        "No build output at .output/public: this target renders per request, so there is no build-time HTML to check.",
      );
      expect(said, "the report names the project's directory, not this machine's").not.toContain(root);
      expect(said).not.toContain("\\");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("seo lastmod and robots.txt order", () => {
  it("dates every URL with the build date by default and leaves it out when lastmod is false", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const buildDir = await mkdtemp(path.join(os.tmpdir(), "resux-seo-lastmod-"));
    const hooks = new Map<string, (payload: unknown) => unknown>();
    const context = {
      buildDir,
      options: {},
      hook(name: string, handler: (payload: unknown) => unknown) {
        hooks.set(name, handler);
      },
      addCss() {},
      addHead() {}
    };
    const run = async (options: Record<string, unknown>) => {
      await seoModule.setup({ ...seoModule.defaults, siteUrl: "https://example.com", ...options }, context as never);
      await hooks.get("pages:resolved")?.({ pages: [{ id: "index", path: "/" }] });
      return readFile(path.join(buildDir, "public", "sitemap.xml"), "utf8");
    };
    try {
      expect(await run({})).toContain(`<lastmod>${new Date().toISOString().slice(0, 10)}</lastmod>`);
      expect(await run({ lastmod: false })).not.toContain("lastmod");
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  });

  it("writes the wildcard group first, then contributed groups, then the Sitemap line", () => {
    const robots = buildRobotsTxt({
      siteUrl: "https://example.com/",
      allow: ["/public"],
      disallow: ["/private"],
      groups: [{ userAgent: "GPTBot", disallow: ["/"] }],
    });
    const lines = robots.trimEnd().split("\n");
    expect(lines[0]).toBe("User-agent: *");
    expect(lines[1]).toBe("Allow: /public");
    expect(lines[2]).toBe("Disallow: /private");
    expect(lines).toContain("User-agent: GPTBot");
    expect(lines.indexOf("User-agent: GPTBot")).toBeGreaterThan(lines.indexOf("Disallow: /private"));
    expect(lines[lines.length - 1]).toBe("Sitemap: https://example.com/sitemap.xml");
    const noSitemapLine = buildRobotsTxt({ siteUrl: "https://example.com", groups: [{ userAgent: "GPTBot", disallow: ["/"] }], sitemap: false });
    expect(noSitemapLine).not.toContain("Sitemap:");
    expect(noSitemapLine).toContain("User-agent: GPTBot");
  });

  it("omits lastmod from the XML when the sitemap is built without a date", () => {
    expect(buildSitemapXml(["/x"], { siteUrl: "https://example.com" })).not.toContain("lastmod");
  });
});

describe("theme script switches", () => {
  it("turns the transition suppression on only when disableTransition is set", () => {
    expect(createThemeScript(resolveThemeConfig({ disableTransition: true }))).toContain('"t":true');
    expect(createThemeScript(resolveThemeConfig({ disableTransition: false }))).toContain('"t":false');
  });

  it("sets the color-scheme property only when colorScheme is on", () => {
    expect(createThemeScript(resolveThemeConfig({ colorScheme: true }))).toContain('"c":true');
    expect(createThemeScript(resolveThemeConfig({ colorScheme: false }))).toContain('"c":false');
  });
});

describe("useResuxImage explicit disabling values", () => {
  function installImageApp(): void {
    const provides: Record<string, unknown> = {};
    (globalThis as Record<string, unknown>).__RESUX_APP__ = {
      provides,
      provide(key: string, value: unknown) {
        provides[key] = value;
      },
      route: { path: "/p", params: {}, query: {} },
      $config: { public: {} },
    };
  }

  it("leaves format and quality out of the URL when they are false", () => {
    installImageApp();
    const image = useResuxImage();
    const disabled = image("/a.jpg", { width: 400, format: false, quality: false });
    expect(disabled).not.toContain("f=");
    expect(disabled).not.toContain("q=");
    const enabled = image("/a.jpg", { width: 400, format: "webp", quality: 82 });
    expect(enabled).toContain("f=webp");
    expect(enabled).toContain("q=82");
  });
});
