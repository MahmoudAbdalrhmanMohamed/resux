import { describe, expect, it } from "vitest";
import {
  breadcrumbItemsForPath,
  buildArticleJsonLd,
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildOrganizationJsonLd,
  buildWebsiteJsonLd,
  jsonLdScript,
} from "../src/aeo/jsonld.js";
import { buildLlmsFullTxt, buildLlmsTxt, htmlToText } from "../src/aeo/llms.js";

const siteUrl = "https://example.com";

describe("organization and website", () => {
  it("writes the fields it is given and nothing else", () => {
    const organization = buildOrganizationJsonLd({ name: "Acme", url: siteUrl, sameAs: ["https://x.com/acme"] });
    expect(organization).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Acme",
      url: siteUrl,
      sameAs: ["https://x.com/acme"],
    });
  });

  it("drops empty fields instead of writing blank strings", () => {
    const organization = buildOrganizationJsonLd({ name: "Acme", url: siteUrl, logo: "  ", description: "" });
    expect(organization).not.toHaveProperty("logo");
    expect(organization).not.toHaveProperty("description");
    expect(organization).not.toHaveProperty("sameAs");
  });

  it("strips a trailing slash from the site url", () => {
    expect(buildWebsiteJsonLd({ name: "Acme", url: "https://example.com/" }).url).toBe(siteUrl);
  });
});

describe("breadcrumbs", () => {
  it("has nothing to describe for the home page", () => {
    expect(buildBreadcrumbJsonLd(breadcrumbItemsForPath("/", { siteName: "Acme" }), { siteUrl })).toBeNull();
  });

  it("numbers the trail from one and makes urls absolute", () => {
    const items = breadcrumbItemsForPath("/docs/getting-started", { siteName: "Acme" });
    expect(items).toEqual([
      { name: "Acme", url: "/" },
      { name: "Docs", url: "/docs" },
      { name: "Getting Started", url: "/docs/getting-started" },
    ]);
    const jsonLd = buildBreadcrumbJsonLd(items, { siteUrl });
    expect(jsonLd?.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Acme", item: "https://example.com/" },
      { "@type": "ListItem", position: 2, name: "Docs", item: "https://example.com/docs" },
      { "@type": "ListItem", position: 3, name: "Getting Started", item: "https://example.com/docs/getting-started" },
    ]);
  });

  it("ignores query strings and a trailing slash", () => {
    expect(breadcrumbItemsForPath("/blog/post/?page=2").map((item) => item.url)).toEqual(["/blog", "/blog/post"]);
  });
});

describe("article", () => {
  it("keeps the dates it is given and leaves out the ones it is not", () => {
    const article = buildArticleJsonLd({ headline: "Hello", url: "https://example.com/blog/hello", datePublished: "2026-12-05" });
    expect(article.datePublished).toBe("2026-12-05");
    expect(article).not.toHaveProperty("dateModified");
    expect(article).not.toHaveProperty("author");
  });

  it("nests the publisher only when a name is given", () => {
    expect(buildArticleJsonLd({ headline: "A", url: "https://example.com/a" })).not.toHaveProperty("publisher");
    expect(buildArticleJsonLd({ headline: "A", url: "https://example.com/a", publisherName: "Acme", publisherUrl: siteUrl }).publisher)
      .toEqual({ "@type": "Organization", name: "Acme", url: siteUrl });
  });
});

describe("faq", () => {
  it("is null without a complete pair", () => {
    expect(buildFaqJsonLd([])).toBeNull();
    expect(buildFaqJsonLd([{ question: "Why?", answer: "  " }])).toBeNull();
  });

  it("writes one Question per pair", () => {
    const faq = buildFaqJsonLd([{ question: "Why?", answer: "Because." }]);
    expect(faq?.mainEntity).toEqual([
      { "@type": "Question", name: "Why?", acceptedAnswer: { "@type": "Answer", text: "Because." } },
    ]);
  });
});

describe("jsonLdScript", () => {
  it("escapes a closing script tag inside the payload", () => {
    const entry = jsonLdScript({ name: "</script><script>alert(1)</script>" });
    expect(entry.type).toBe("application/ld+json");
    expect(String(entry.textContent)).not.toContain("</script>");
    expect(JSON.parse(String(entry.textContent))).toEqual({ name: "</script><script>alert(1)</script>" });
  });
});

describe("llms.txt", () => {
  it("lists every page once, sorted, with absolute urls", () => {
    const file = buildLlmsTxt({
      name: "Acme",
      summary: "We ship things.",
      siteUrl,
      entries: [{ path: "/blog" }, { path: "/" }, { path: "/docs", title: "Docs", description: "How it works." }],
    });
    expect(file.startsWith("# Acme\n\n> We ship things.\n\n## Pages\n")).toBe(true);
    expect(file).toContain("- [Home](https://example.com/)");
    expect(file).toContain("- [Blog](https://example.com/blog)");
    expect(file).toContain("- [Docs](https://example.com/docs): How it works.");
    expect(file.indexOf("/blog")).toBeLessThan(file.indexOf("/docs"));
  });

  it("writes the heading and summary even with no pages", () => {
    expect(buildLlmsTxt({ name: "Acme", siteUrl, entries: [] })).toBe("# Acme\n");
  });
});

describe("resux:aeo module wiring", () => {
  const makeContext = (buildDir: string) => {
    const hooks = new Map<string, (payload: unknown) => unknown>();
    const head: Array<Record<string, unknown>> = [];
    const runtimeConfig: Array<Record<string, unknown>> = [];
    const context = {
      rootDir: buildDir,
      buildDir,
      options: {},
      hook(name: string, handler: (payload: unknown) => unknown) {
        hooks.set(name, handler);
      },
      addHead(entry: Record<string, unknown>) {
        head.push(entry);
      },
      extendRuntimeConfig(entry: Record<string, unknown>) {
        runtimeConfig.push(entry);
      },
    };
    return { hooks, head, runtimeConfig, context };
  };

  it("puts Organization and WebSite in the app head and writes llms.txt", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const aeoModule = (await import("../src/aeo/index.js")).default as any;
    const buildDir = await mkdtemp(path.join(os.tmpdir(), "resux-aeo-"));
    try {
      const { hooks, head, runtimeConfig, context } = makeContext(buildDir);
      await aeoModule.setup(
        { ...aeoModule.defaults, siteUrl: "https://example.com/", name: "Acme", description: "We ship things." },
        context,
      );
      const scripts = (head[0]?.script ?? []) as Array<Record<string, unknown>>;
      expect(scripts).toHaveLength(2);
      const organization = JSON.parse(String(scripts[0].textContent));
      expect(organization["@type"]).toBe("Organization");
      expect(organization.url).toBe("https://example.com");
      expect(JSON.parse(String(scripts[1].textContent))["@type"]).toBe("WebSite");
      expect(runtimeConfig[0]).toEqual({ public: { aeo: { siteUrl: "https://example.com", name: "Acme" } } });
      await hooks.get("pages:resolved")!({ pages: [{ path: "/" }, { path: "/about" }, { path: "/about/[id]" }] });
      const file = await readFile(path.join(buildDir, "public", "llms.txt"), "utf8");
      expect(file).toContain("# Acme");
      expect(file).toContain("- [About](https://example.com/about)");
      expect(file).not.toContain("[id]");
    } finally {
      await rm(buildDir, { recursive: true, force: true });
    }
  });

  it("does nothing without a siteUrl", async () => {
    const aeoModule = (await import("../src/aeo/index.js")).default as any;
    const hooks = new Map<string, unknown>();
    const head: unknown[] = [];
    await aeoModule.setup({ ...aeoModule.defaults }, {
      hook: (name: string, handler: unknown) => hooks.set(name, handler),
      addHead: (entry: unknown) => head.push(entry),
      extendRuntimeConfig: () => {},
    });
    expect(hooks.size).toBe(0);
    expect(head).toHaveLength(0);
  });
});

describe("llms-full.txt", () => {
  it("reads the visible text of a rendered page", () => {
    const text = htmlToText(
      "<html><head><style>body{}</style><script>var x = 1;</script></head>"
      + "<body><nav>menu</nav><main><h1>Hello</h1><p>Body &amp; more.</p></main></body></html>",
    );
    expect(text).toBe("Hello Body & more.");
    expect(text).not.toContain("menu");
    expect(text).not.toContain("var x");
  });

  it("writes one section per rendered page, in path order, and leaves empty pages out", () => {
    const file = buildLlmsFullTxt({
      name: "Acme",
      summary: "We ship things.",
      siteUrl,
      pages: [{ path: "/docs", text: "Docs text." }, { path: "/", text: "Home text." }, { path: "/blank", text: "   " }],
    });
    expect(file.startsWith("# Acme\n\n> We ship things.\n")).toBe(true);
    expect(file).toContain("## /\n\nHome text.");
    expect(file).toContain("## /docs\n\nDocs text.");
    expect(file).not.toContain("/blank");
    expect(file.indexOf("## /\n")).toBeLessThan(file.indexOf("## /docs"));
  });
});
