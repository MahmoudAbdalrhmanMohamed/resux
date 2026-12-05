import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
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
import { buildLlmsTxt, type LlmsTxtEntry } from "./llms.js";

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
  const origin = String(aeo.siteUrl ?? "").trim().replace(/\/+$/, "") || String(route.origin ?? "").trim().replace(/\/+$/, "");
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

export default /* @__PURE__ */ defineResuxModule<ResuxAeoModuleOptions>({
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
    const origin = siteUrl.replace(/\/+$/, "");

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

    if (options.llmsTxt === false) {
      return;
    }
    const publicDir = path.join(resux.buildDir, "public");
    mkdirSync(publicDir, { recursive: true });
    resux.hook("pages:resolved", async (payload) => {
      const pages = pageRecords((payload as { pages?: Array<Record<string, unknown>> }).pages ?? []);
      const entries: LlmsTxtEntry[] = pages.map((page) => {
        const extra = options.pages?.[page.path];
        return { path: page.path, title: extra?.title, description: extra?.description };
      });
      const file = buildLlmsTxt({ name, summary: options.description, siteUrl: origin, entries });
      await writeFile(path.join(publicDir, "llms.txt"), file, "utf8");
    });

  },
});
