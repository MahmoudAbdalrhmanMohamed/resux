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
  const origin = siteUrl.trim().replace(/\/+$/, "");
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
  const last = entry.path.replace(/\/+$/, "").split("/").pop() ?? entry.path;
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
