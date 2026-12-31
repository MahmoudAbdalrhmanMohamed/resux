import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AI_CRAWLERS, resolveAiCrawlerGroups, robotsBypassAgents } from "../src/geo/crawlers.js";
import { analyzeHtml, formatAiDeliveryReport, scanAiDelivery } from "../src/geo/delivery.js";
import { buildRobotsTxt } from "../src/seo/sitemap.js";

const makeContext = (buildDir: string) => {
  const hooks = new Map<string, (payload: unknown) => unknown>();
  return {
    hooks,
    context: {
      rootDir: buildDir,
      buildDir,
      options: {},
      hook(name: string, handler: (payload: unknown) => unknown) {
        hooks.set(name, handler);
      },
    } as any,
  };
};

const tempDir = (prefix: string) => mkdtemp(path.join(os.tmpdir(), prefix));

describe("resux:geo crawler policy", () => {
  it("open writes no groups, so robots.txt is byte-identical to one without the module", () => {
    expect(resolveAiCrawlerGroups("open")).toEqual([]);
    const plain = buildRobotsTxt({ siteUrl: "https://example.com" });
    expect(buildRobotsTxt({ siteUrl: "https://example.com", groups: resolveAiCrawlerGroups("open") })).toBe(plain);
  });

  it("search-only allows the answer crawlers and blocks the training ones", () => {
    const groups = resolveAiCrawlerGroups("search-only");
    expect(groups).toHaveLength(AI_CRAWLERS.length);
    for (const crawler of AI_CRAWLERS) {
      const group = groups.find((entry) => entry.userAgent === crawler.userAgent)!;
      if (crawler.purpose === "answer") {
        expect(group).toEqual({ userAgent: crawler.userAgent, allow: ["/"] });
      } else {
        expect(group).toEqual({ userAgent: crawler.userAgent, disallow: ["/"] });
      }
    }
    const text = buildRobotsTxt({ siteUrl: "https://example.com", groups });
    expect(text).toContain("User-agent: GPTBot\nDisallow: /");
    expect(text).toContain("User-agent: OAI-SearchBot\nAllow: /");
    expect(text.indexOf("User-agent: *")).toBe(0);
    expect(text.trim().endsWith("Sitemap: https://example.com/sitemap.xml")).toBe(true);
  });

  it("closed blocks every listed crawler and nothing else", () => {
    const groups = resolveAiCrawlerGroups("closed");
    expect(groups.every((group) => group.disallow?.[0] === "/" && !group.allow)).toBe(true);
    expect(buildRobotsTxt({ siteUrl: "https://example.com", groups })).not.toContain("User-agent: Googlebot");
  });

  it("lists each crawler once", () => {
    const names = AI_CRAWLERS.map((crawler) => crawler.userAgent);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("resux:geo answer-time agents", () => {
  const answer = ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Claude-SearchBot", "Claude-User", "Perplexity-User", "Amzn-SearchBot", "Amzn-User", "Meta-ExternalFetcher"];

  it("classifies the search and user-triggered agents as answer-time", () => {
    for (const name of answer) {
      expect(AI_CRAWLERS.find((crawler) => crawler.userAgent === name)?.purpose, name).toBe("answer");
    }
    expect(AI_CRAWLERS.filter((crawler) => crawler.purpose === "answer")).toHaveLength(answer.length);
  });

  it("search-only allows every answer-time agent, closed blocks every one", () => {
    const searchOnly = buildRobotsTxt({ siteUrl: "https://example.com", groups: resolveAiCrawlerGroups("search-only") });
    const closed = buildRobotsTxt({ siteUrl: "https://example.com", groups: resolveAiCrawlerGroups("closed") });
    for (const name of answer) {
      expect(searchOnly, name).toContain(`User-agent: ${name}\nAllow: /`);
      expect(closed, name).toContain(`User-agent: ${name}\nDisallow: /`);
    }
  });

  it("names the agents whose operators say they may not follow robots.txt, and only under a policy", () => {
    expect(robotsBypassAgents("open")).toEqual([]);
    expect(robotsBypassAgents("search-only")).toEqual(["Amzn-User", "Meta-ExternalFetcher"]);
    expect(robotsBypassAgents("closed")).toEqual(["Amzn-User", "Meta-ExternalFetcher"]);
  });

  it("says so in the delivery report, with and without built HTML", async () => {
    // A report with no rows is built the way the product builds one, not hand-written: an empty report has to name its
    // reason, so the only way to hold one is to ask the scanner for it.
    const empty = await scanAiDelivery(path.join(await mkdtemp(path.join(os.tmpdir(), "resux-geo-bypass-")), ".output", "public"));
    expect(formatAiDeliveryReport(empty, ["Amzn-User", "Meta-ExternalFetcher"])).toContain(
      "robots.txt cannot stop Amzn-User, Meta-ExternalFetcher",
    );
    const withRows = formatAiDeliveryReport({ rows: [analyzeHtml("/", "<main>Hi there</main>")], empty: 0 }, ["Amzn-User"]);
    expect(withRows).toContain("robots.txt cannot stop Amzn-User");
    expect(formatAiDeliveryReport(empty)).not.toContain("cannot stop");
  });
});

describe("resux:geo module and the single robots writer", () => {
  it("seo writes one robots.txt that carries the geo groups, in either setup order", async () => {
    const seoModule = (await import("../src/seo/index.js")).default as any;
    const geoModule = (await import("../src/geo/index.js")).default as any;
    for (const order of ["seo-first", "geo-first"] as const) {
      const buildDir = await tempDir(`resux-geo-${order}-`);
      try {
        const seo = makeContext(buildDir);
        const geo = makeContext(buildDir);
        const setupSeo = () => seoModule.setup({ ...seoModule.defaults, siteUrl: "https://example.com" }, seo.context);
        const setupGeo = () => geoModule.setup({ ...geoModule.defaults, aiCrawlers: "search-only" }, geo.context);
        if (order === "seo-first") {
          await setupSeo();
          await setupGeo();
        } else {
          await setupGeo();
          await setupSeo();
        }
        const payload = { pages: [{ id: "index", path: "/" }] };
        await geo.hooks.get("pages:resolved")!(payload);
        await seo.hooks.get("pages:resolved")!(payload);
        const robots = await readFile(path.join(buildDir, "public", "robots.txt"), "utf8");
        expect(robots.match(/User-agent: GPTBot/g)).toHaveLength(1);
        expect(robots.match(/User-agent: \*/g)).toHaveLength(1);
        expect(robots).toContain("User-agent: PerplexityBot\nAllow: /");
        expect(robots).toContain("Sitemap: https://example.com/sitemap.xml");
      } finally {
        await rm(buildDir, { recursive: true, force: true });
      }
    }
  });

  it("writes robots.txt itself when seo is not writing one", async () => {
    const geoModule = (await import("../src/geo/index.js")).default as any;
    const buildDir = await tempDir("resux-geo-alone-");
    try {
      const geo = makeContext(buildDir);
      await geoModule.setup({ ...geoModule.defaults, aiCrawlers: "closed" }, geo.context);
      await geo.hooks.get("pages:resolved")!({ pages: [] });
      const robots = await readFile(path.join(buildDir, "public", "robots.txt"), "utf8");
      expect(robots).toContain("User-agent: ClaudeBot\nDisallow: /");
      expect(robots).not.toContain("Sitemap:");
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  });

  it("with the open policy registers no robots writer and writes nothing", async () => {
    const geoModule = (await import("../src/geo/index.js")).default as any;
    const buildDir = await tempDir("resux-geo-open-");
    try {
      const geo = makeContext(buildDir);
      await geoModule.setup({ ...geoModule.defaults }, geo.context);
      expect(geo.hooks.has("pages:resolved")).toBe(false);
      expect(geo.hooks.has("build:finished")).toBe(true);
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  });

  it("rejects an unknown policy instead of falling back to open", async () => {
    const geoModule = (await import("../src/geo/index.js")).default as any;
    const geo = makeContext("/tmp/never-written");
    expect(() => geoModule.setup({ ...geoModule.defaults, aiCrawlers: "block-all" }, geo.context)).toThrow(
      /aiCrawlers must be/,
    );
  });

  it("is a builtin module under resux:geo", async () => {
    const { readFile: read } = await import("node:fs/promises");
    const source = await read(path.resolve(__dirname, "../src/compiler/index.ts"), "utf8");
    expect(source).toContain('geo: geoBuiltinModule');
    expect(source).toContain('"resuxjs/geo": geoBuiltinModule');
  });
});

describe("resux:geo delivery report", () => {
  it("counts visible words, ignoring scripts and styles, and the JSON-LD blocks", () => {
    const row = analyzeHtml("/a", `<html><head><style>p{}</style><script type="application/ld+json">{}</script><script>var x=1</script></head><body><main><h1>Hello world</h1><p>Two more</p></main></body></html>`);
    expect(row).toMatchObject({ route: "/a", words: 4, content: "content", jsonLd: 1 });
    expect(row.bytes).toBeGreaterThan(50);
  });

  it("flags a page whose text only appears after the client bundle runs", () => {
    const row = analyzeHtml("/spa", `<html><body><div id="app"></div><script type="module" src="/x.js"></script></body></html>`);
    expect(row).toMatchObject({ words: 0, content: "empty", jsonLd: 0 });
  });

  it("scans a public directory and maps files to routes", async () => {
    const dir = await tempDir("resux-geo-scan-");
    try {
      await mkdir(path.join(dir, "docs", "intro"), { recursive: true });
      await writeFile(path.join(dir, "index.html"), "<main>Home page text</main>");
      await writeFile(path.join(dir, "about.html"), "<div id=app></div>");
      await writeFile(path.join(dir, "docs", "intro", "index.html"), "<main>Intro</main>");
      await writeFile(path.join(dir, "robots.txt"), "ignored");
      const report = await scanAiDelivery(dir);
      expect(report.rows.map((row) => row.route)).toEqual(["/", "/about", "/docs/intro"]);
      expect(report.empty).toBe(1);
      const text = formatAiDeliveryReport(report);
      expect(text).toContain("1 of 3 page(s) have no text in their HTML");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("says plainly when there is no build-time HTML", async () => {
    const report = await scanAiDelivery("/tmp/resux-geo-does-not-exist");
    expect(report.rows).toEqual([]);
    expect(formatAiDeliveryReport(report)).toContain("renders per request");
  });
});
