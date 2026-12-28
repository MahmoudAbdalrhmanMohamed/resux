import { isRouteIndexable, resolveIndexabilityOptions } from "../core/indexability.js";
import { trimTrailingSlashes } from "../core/text.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  defineResuxModule,
  useHead,
  useRoute,
  useRuntimeConfig,
  type ResuxModuleContext,
} from "../runtime/index.js";
import {
  breadcrumbItemsForPath,
  buildArticleJsonLd,
  buildBreadcrumbJsonLd,
  buildFaqJsonLd,
  buildOrganizationJsonLd,
  buildWebsiteJsonLd,
  jsonLdScript,
  type AeoArticleInput,
  type AeoBreadcrumbItem,
  type AeoFaqItem,
} from "./jsonld.js";
import { assertLlmsFullAnswerable, buildLlmsFullTxt, buildLlmsTxt, htmlToText, type LlmsTxtEntry } from "./llms.js";

export { buildLlmsFullTxt, buildLlmsTxt, htmlToText } from "./llms.js";

export interface ResuxAeoModuleOptions {
  /** Absolute origin of the site, for example `https://example.com`. Without it the module does nothing. */
  siteUrl?: string;
  /** Organization name, written into the Organization and WebSite blocks and used as the first breadcrumb. */
  name?: string;
  description?: string;
  logo?: string;
  sameAs?: string[];
  /** Write `llms.txt` from the route manifest. Defaults to true. */
  llmsTxt?: boolean;
  /**
   * Write `llms-full.txt` from the rendered pages. Defaults to true. Needs the rendered HTML, which a build does not
   * have until Nitro has prerendered, so the writer has to run after the Nitro build; see the module notes.
   */
  llmsFullTxt?: boolean;
  /** Per-page summaries for `llms.txt`, keyed by path. */
  pages?: Record<string, { title?: string; description?: string }>;
}

export interface UseAeoInput {
  /** Canonical URL of this page. Defaults to `siteUrl` + the current path. */
  url?: string;
  /** Write the canonical link. Defaults to true. */
  canonical?: boolean;
  /** Article markup. `url` comes from the canonical URL, so it is not passed here. */
  article?: Omit<AeoArticleInput, "url">;
  /** Question/answer pairs, written as FAQPage only when the page supplies both sides. */
  faq?: AeoFaqItem[];
  /** Breadcrumb trail. Defaults to one derived from the path. Pass `false` to write none. */
  breadcrumb?: AeoBreadcrumbItem[] | false;
}

interface AeoRuntimeConfig {
  siteUrl?: string;
  name?: string;
}

// A dynamic route has no single URL, so it is not a link `llms.txt` can give. Same rule as the sitemap.
const pageRecords = (pages: Array<Record<string, unknown>>): Array<{ path: string }> =>
  pages
    .map((page) => ({ path: typeof page.path === "string" ? page.path : "" }))
    .filter((page) => page.path.length > 0 && !page.path.includes("[") && !page.path.includes(":"));

/**
 * Adds this page's own machine-readable description: a canonical link, an Article block when the page passes article
 * fields, a FAQPage block when it passes question/answer pairs, and a BreadcrumbList derived from the path.
 *
 * It runs inside a component setup, so it is called from the page itself: `useAeo({ article: { headline } })`.
 */
export function useAeo(input: UseAeoInput = {}): void {
  const route = useRoute();
  const runtimeConfig = useRuntimeConfig() as { public?: { aeo?: AeoRuntimeConfig; i18n?: unknown } };
  const aeo = runtimeConfig.public?.aeo ?? {};
  const origin = trimTrailingSlashes(String(aeo.siteUrl ?? "").trim()) || trimTrailingSlashes(String(route.origin ?? "").trim());
  const canonicalUrl = input.url
    ? input.url
    : origin
      ? `${origin}${route.path === "/" ? "/" : route.path}`
      : "";
  const scripts: Array<Record<string, unknown>> = [];
  if (input.article) {
    scripts.push(jsonLdScript(buildArticleJsonLd({ ...input.article, url: canonicalUrl })));
  }
  if (input.faq && input.faq.length > 0) {
    const faq = buildFaqJsonLd(input.faq);
    if (faq) {
      scripts.push(jsonLdScript(faq));
    }
  }
  if (input.breadcrumb !== false) {
    const items = input.breadcrumb
      ?? breadcrumbItemsForPath(route.path, { siteName: aeo.name, siteUrl: origin });
    const breadcrumb = buildBreadcrumbJsonLd(items, { siteUrl: origin });
    if (breadcrumb) {
      scripts.push(jsonLdScript(breadcrumb));
    }
  }
  // resux:i18n already writes the canonical link, with the locale prefix normalized. Writing a second one here would
  // give the page two canonical URLs, so an app with i18n keeps the one i18n owns.
  const i18nOwnsCanonical = Boolean(runtimeConfig.public?.i18n);
  const links = input.canonical === false || !canonicalUrl || i18nOwnsCanonical
    ? []
    : [{ rel: "canonical", href: canonicalUrl }];
  useHead({ link: links, script: scripts });
}

// Pages call useAeo() without an import, the same way they call useHead(). The runtime setup contexts look the
// function up here, so a project without the aeo module simply gets a no-op instead of a ReferenceError.
if (typeof globalThis !== "undefined") {
  (globalThis as { __RESUX_USE_AEO__?: typeof useAeo }).__RESUX_USE_AEO__ ??= useAeo;
}

export default /* @__PURE__ */ defineResuxModule<ResuxAeoModuleOptions>({
  meta: { configKey: "aeo" },
  defaults: {
    siteUrl: "",
    name: "",
    description: "",
    logo: "",
    sameAs: [],
    llmsTxt: true,
    llmsFullTxt: true,
    pages: {},
  },
  setup(options, resux: ResuxModuleContext) {
    const siteUrl = String(options.siteUrl ?? "").trim();
    if (!siteUrl) {
      return;
    }
    const name = String(options.name ?? "").trim() || new URL(siteUrl).hostname;
    const origin = trimTrailingSlashes(siteUrl);
    // Both files this module writes list the site, so both ask the same rule the sitemap asks: a route the project
    // excludes from the sitemap is not a page llms.txt should offer a reader either.
    const indexability = resolveIndexabilityOptions(resux.options);

    // Organization and WebSite describe the site, not the page, so they go into the app head once and every page carries
    // them. Anything page-specific is written by useAeo(), which knows the route.
    const organization = buildOrganizationJsonLd({
      name,
      url: origin,
      logo: options.logo,
      description: options.description,
      sameAs: options.sameAs,
    });
    const website = buildWebsiteJsonLd({
      name,
      url: origin,
      description: options.description,
    });
    resux.addHead({ script: [jsonLdScript(organization), jsonLdScript(website)] });
    resux.extendRuntimeConfig({ public: { aeo: { siteUrl: origin, name } } });

    if (options.llmsFullTxt !== false) {
      // Server targets render per request, so no prerendered HTML exists at build time. The module contributes a Nitro
      // route through the `nitro:handlers` hook: it renders each route once through Nitro's in-process $fetch, builds
      // the text with the same builder the static path uses, and caches it for the process. On a static target the
      // file written below at build:finished is served as a public asset ahead of this route.
      let routes: string[] = [];
      // Whether this build registered the request-time handler. A server target answers /llms-full.txt through it, so a
      // build with no file and no handler answers 404, which is what the check at build:finished refuses to ship.
      let handlerRegistered = false;
      resux.hook("pages:resolved", (payload) => {
        routes = pageRecords((payload as { pages?: Array<Record<string, unknown>> }).pages ?? [])
          .map((page) => page.path)
          .filter((route) => isRouteIndexable(route, indexability));
      });
      resux.hook("nitro:handlers", (payload) => {
        const appRoot = path.dirname(resux.buildDir);
        const file = path.join(appRoot, ".resux-nitro", "modules", "aeo-llms-full.mjs");
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(
          file,
          `import { buildLlmsFullTxt, htmlToText } from "resuxjs/aeo";

const ROUTES = ${JSON.stringify(routes)};
const NAME = ${JSON.stringify(name)};
const SUMMARY = ${JSON.stringify(options.description ?? "")};
const SITE_URL = ${JSON.stringify(origin)};
let cached = null;

export default async function aeoLlmsFullHandler(event) {
  if (cached === null) {
    const pages = [];
    for (const route of ROUTES) {
      try {
        const html = await $fetch(route, { responseType: "text" });
        pages.push({ path: route, text: htmlToText(html) });
      } catch {
        // A route that cannot be rendered (a dynamic route, an error page) is left out rather than written empty.
      }
    }
    cached = buildLlmsFullTxt({ name: NAME, summary: SUMMARY, siteUrl: SITE_URL, pages });
  }
  event.node.res.setHeader("content-type", "text/plain; charset=utf-8");
  return cached;
}
`,
          "utf8",
        );
        (payload as { handlers: Array<{ route: string; handler: string }> }).handlers.push({
          route: "/llms-full.txt",
          handler: file,
        });
        handlerRegistered = true;
      });

      // Runs after the Nitro build, when the prerendered HTML is on disk. Writing at build:done loses the file: Nitro
      // replaces .output/public afterwards.
      resux.hook("build:finished", async (payload) => {
        const { appRoot } = payload as { appRoot: string };
        const outputPublic = path.join(appRoot, ".output", "public");
        const files = await collectHtmlFiles(outputPublic);
        if (files.length === 0) {
          // The line has to be true of the target it prints on: a server target answers through the handler, and a target
          // without one answers nothing, which the check below refuses.
          console.log(
            "[resux:aeo] No rendered HTML in .output/public, so llms-full.txt was not written. "
            + (handlerRegistered
              ? "This target renders per request; /llms-full.txt is served by the request-time handler instead."
              : "This target has no request-time handler either."),
          );
          assertLlmsFullAnswerable({
            routes,
            fileWritten: false,
            handlerRegistered,
            target: deployTargetOf(resux.options),
          });
          return;
        }
        const pages: Array<{ path: string; text: string }> = [];
        for (const file of files.sort((left, right) => left.localeCompare(right))) {
          pages.push({ path: routeFromFile(outputPublic, file), text: htmlToText(await readFile(file, "utf8")) });
        }
        await writeFile(path.join(outputPublic, "llms-full.txt"), buildLlmsFullTxt({
          name,
          summary: options.description,
          siteUrl: origin,
          pages,
        }), "utf8");
        const rendered = pages.filter((page) => page.text.length > 0).length;
        console.log(`[resux:aeo] llms-full.txt: ${rendered} rendered page(s) of ${pages.length}`);
      });
    }

    if (options.llmsTxt === false) {
      return;
    }
    const publicDir = path.join(resux.buildDir, "public");
    mkdirSync(publicDir, { recursive: true });
    resux.hook("pages:resolved", async (payload) => {
      const pages = pageRecords((payload as { pages?: Array<Record<string, unknown>> }).pages ?? [])
        .filter((page) => isRouteIndexable(page.path, indexability));
      const entries: LlmsTxtEntry[] = pages.map((page) => {
        const extra = options.pages?.[page.path];
        return { path: page.path, title: extra?.title, description: extra?.description };
      });
      const file = buildLlmsTxt({ name, summary: options.description, siteUrl: origin, entries });
      await writeFile(path.join(publicDir, "llms.txt"), file, "utf8");
    });

  },
});

/** The deploy target as the project config names it, for a message that has to say which target it is talking about. */
function deployTargetOf(options: unknown): string {
  const target = (options as { deploy?: { target?: unknown } } | null)?.deploy?.target;
  return typeof target === "string" && target.trim() ? target.trim() : "auto";
}

/** Route path for a file under the public directory: `index.html` is the directory route. */
function routeFromFile(publicDir: string, file: string): string {
  const relative = path.relative(publicDir, file).split(path.sep).join("/");
  const withoutIndex = relative.replace(/(^|\/)index\.html$/, "");
  const withoutExtension = withoutIndex.replace(/\.html$/, "");
  return trimTrailingSlashes(`/${withoutExtension}`) || "/";
}

async function collectHtmlFiles(dir: string, found: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectHtmlFiles(full, found);
    } else if (entry.name.endsWith(".html")) {
      found.push(full);
    }
  }
  return found;
}
