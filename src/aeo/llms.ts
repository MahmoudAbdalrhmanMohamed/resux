import { trimTrailingSlashes } from "../core/text.js";
/**
 * `llms.txt`: a short, machine-readable index of the site. One file, built from the route manifest the compiler already
 * resolved. There is no "full" variant: that would restate every page, and the compiler does not hold page text for a
 * server build, so writing one would mean inventing content.
 */

export interface LlmsTxtEntry {
  path: string;
  title?: string;
  description?: string;
}

export interface LlmsTxtOptions {
  name: string;
  summary?: string;
  siteUrl: string;
  entries: LlmsTxtEntry[];
}

const absolute = (siteUrl: string, route: string): string => {
  const origin = trimTrailingSlashes(siteUrl.trim());
  return `${origin}${route === "/" ? "/" : route}`;
};

const labelFor = (entry: LlmsTxtEntry): string => {
  const title = entry.title?.trim();
  if (title) {
    return title;
  }
  if (entry.path === "/") {
    return "Home";
  }
  const last = trimTrailingSlashes(entry.path).split("/").pop() ?? entry.path;
  return last.replace(/[-_]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
};

export function buildLlmsTxt(options: LlmsTxtOptions): string {
  const lines: string[] = [`# ${options.name.trim()}`];
  const summary = options.summary?.trim();
  if (summary) {
    lines.push("", `> ${summary}`);
  }
  const entries = options.entries
    .filter((entry) => entry.path.startsWith("/"))
    .sort((left, right) => left.path.localeCompare(right.path));
  if (entries.length > 0) {
    lines.push("", "## Pages", "");
    for (const entry of entries) {
      const description = entry.description?.trim();
      lines.push(`- [${labelFor(entry)}](${absolute(options.siteUrl, entry.path)})${description ? `: ${description}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export interface LlmsFullPage {
  path: string;
  text: string;
}

export interface LlmsFullTxtOptions {
  name: string;
  summary?: string;
  siteUrl: string;
  pages: LlmsFullPage[];
}

/**
 * Visible text of a rendered page: scripts, styles and tags removed, whitespace collapsed. The `<main>` subtree is used
 * when the page has one; otherwise the `<body>`, never the whole document, so a `<title>` or other head text is not
 * counted as page text. A page whose body is empty has no text, whatever its title says.
 */
export function htmlToText(html: string): string {
  const withoutHidden = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const main = withoutHidden.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const visible = main ?? withoutHidden.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? withoutHidden;
  return visible
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The whole site in one file, built from pages that were actually rendered, never from a template or a guess. A page
 * with no visible text is left out: an empty section tells a reader the page is empty, which is a lie about a page that
 * simply had not rendered.
 */
export function buildLlmsFullTxt(options: LlmsFullTxtOptions): string {
  const lines: string[] = [`# ${options.name.trim()}`];
  const summary = options.summary?.trim();
  if (summary) {
    lines.push("", `> ${summary}`);
  }
  const pages = options.pages
    .map((page) => ({ path: page.path, text: page.text.trim() }))
    .filter((page) => page.text.length > 0)
    .sort((left, right) => left.path.localeCompare(right.path));
  for (const page of pages) {
    lines.push("", `## ${page.path === "/" ? "/" : page.path}`, "", page.text);
  }
  return `${lines.join("\n")}\n`;
}
