import { trimSurroundingSlashes, trimTrailingSlashes } from "../core/text.js";
/**
 * JSON-LD builders. Each one returns a plain object; nothing here invents a value the caller did not pass, because a
 * schema.org field that guesses is worse than a field that is missing: an engine that reads a wrong `datePublished`
 * repeats it as fact.
 */

export interface AeoOrganizationInput {
  name: string;
  url: string;
  logo?: string;
  description?: string;
  sameAs?: string[];
}

export interface AeoWebsiteInput {
  name: string;
  url: string;
  description?: string;
  inLanguage?: string;
}

export interface AeoBreadcrumbItem {
  name: string;
  url: string;
}

export interface AeoArticleInput {
  headline: string;
  url: string;
  datePublished?: string;
  dateModified?: string;
  authorName?: string;
  description?: string;
  image?: string;
  publisherName?: string;
  publisherUrl?: string;
}

export interface AeoFaqItem {
  question: string;
  answer: string;
}

export type JsonLdObject = Record<string, unknown>;

const trimToUndefined = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const compact = (value: JsonLdObject): JsonLdObject => {
  const result: JsonLdObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined || entry === null) {
      continue;
    }
    if (Array.isArray(entry) && entry.length === 0) {
      continue;
    }
    result[key] = entry;
  }
  return result;
};

const absolute = (url: string): string => trimTrailingSlashes(url.trim());

export function buildOrganizationJsonLd(input: AeoOrganizationInput): JsonLdObject {
  return compact({
    "@context": "https://schema.org",
    "@type": "Organization",
    name: trimToUndefined(input.name),
    url: trimToUndefined(input.url) ? absolute(String(input.url)) : undefined,
    logo: trimToUndefined(input.logo),
    description: trimToUndefined(input.description),
    sameAs: (input.sameAs ?? []).map((entry) => entry.trim()).filter((entry) => entry.length > 0),
  });
}

export function buildWebsiteJsonLd(input: AeoWebsiteInput): JsonLdObject {
  return compact({
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: trimToUndefined(input.name),
    url: trimToUndefined(input.url) ? absolute(String(input.url)) : undefined,
    description: trimToUndefined(input.description),
    inLanguage: trimToUndefined(input.inLanguage),
  });
}

/** A breadcrumb trail from the path segments, with the site name as the first crumb when one is given. */
export function buildBreadcrumbJsonLd(
  items: AeoBreadcrumbItem[],
  options: { siteUrl?: string } = {},
): JsonLdObject | null {
  const origin = trimToUndefined(options.siteUrl);
  const elementList = items
    .map((item) => ({
      name: trimToUndefined(item.name),
      url: trimToUndefined(item.url),
    }))
    .filter((item): item is { name: string; url: string } => Boolean(item.name && item.url));
  if (elementList.length < 2) {
    return null;
  }
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: elementList.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      ...(origin ? { item: item.url.startsWith("/") ? `${absolute(origin)}${item.url}` : item.url } : { item: item.url }),
    })),
  };
}

/** Crumbs for a route path: `Site` → `/docs` → `/docs/intro`. A one-segment path has nothing to describe. */
export function breadcrumbItemsForPath(
  path: string,
  options: { siteName?: string; siteUrl?: string; label?: (segment: string) => string } = {},
): AeoBreadcrumbItem[] {
  const origin = trimToUndefined(options.siteUrl);
  const clean = `/${trimSurroundingSlashes(String(path || "/").split("?")[0].split("#")[0])}`;
  const segments = clean === "/" ? [] : clean.slice(1).split("/");
  if (segments.length === 0) {
    return [];
  }
  const label = options.label ?? ((segment: string) => segment.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()));
  const items: AeoBreadcrumbItem[] = [];
  if (options.siteName) {
    items.push({ name: options.siteName, url: origin ? `${absolute(origin)}/` : "/" });
  }
  let current = "";
  for (const segment of segments) {
    current += `/${segment}`;
    items.push({ name: label(segment), url: current });
  }
  return items;
}

export function buildArticleJsonLd(input: AeoArticleInput): JsonLdObject {
  const publisher = trimToUndefined(input.publisherName)
    ? compact({
      "@type": "Organization",
      name: input.publisherName,
      url: trimToUndefined(input.publisherUrl),
    })
    : undefined;
  return compact({
    "@context": "https://schema.org",
    "@type": "Article",
    headline: trimToUndefined(input.headline),
    url: trimToUndefined(input.url),
    description: trimToUndefined(input.description),
    image: trimToUndefined(input.image),
    datePublished: trimToUndefined(input.datePublished),
    dateModified: trimToUndefined(input.dateModified),
    author: trimToUndefined(input.authorName) ? { "@type": "Person", name: input.authorName } : undefined,
    publisher,
  });
}

export function buildFaqJsonLd(items: AeoFaqItem[]): JsonLdObject | null {
  const questions = items
    .map((item) => ({ question: trimToUndefined(item.question), answer: trimToUndefined(item.answer) }))
    .filter((item): item is { question: string; answer: string } => Boolean(item.question && item.answer));
  if (questions.length === 0) {
    return null;
  }
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: questions.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
}

/**
 * A `<script type="application/ld+json">` head entry. The payload is serialized with `<` escaped so a value that
 * contains `</script>` cannot end the element early.
 */
export function jsonLdScript(value: JsonLdObject): Record<string, unknown> {
  return {
    type: "application/ld+json",
    textContent: JSON.stringify(value).replace(/</g, "\\u003c"),
  };
}
