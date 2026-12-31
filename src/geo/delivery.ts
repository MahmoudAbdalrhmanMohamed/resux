import { trimTrailingSlashes } from "../core/text.js";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { htmlToText } from "../aeo/llms.js";

export interface AiDeliveryRow {
  route: string;
  /** Size of the HTML file a crawler downloads. */
  bytes: number;
  /** Words of visible text in the HTML itself, without scripts, styles or noscript. */
  words: number;
  /** `content`: the page has text in its HTML. `empty`: the text only appears after the client bundle runs. */
  content: "content" | "empty";
  jsonLd: number;
}

export interface AiDeliveryReport {
  rows: AiDeliveryRow[];
  empty: number;
  /**
   * Why the report has no rows, when it has none. The human report has always said it in a sentence; a consumer reading
   * the JSON could not tell "there was nothing to check" from "the pages were checked and came back empty", which are
   * different answers to the same shape.
   */
  reason?: string;
}

const JSON_LD = /<script[^>]*type=["']application\/ld\+json["'][^>]*>/gi;

export function routeFromHtmlFile(publicDir: string, file: string): string {
  const relative = path.relative(publicDir, file).split(path.sep).join("/");
  const withoutIndex = relative.replace(/(^|\/)index\.html$/, "").replace(/\.html$/, "");
  return trimTrailingSlashes(`/${withoutIndex}`) || "/";
}

async function collectHtml(dir: string, found: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectHtml(full, found);
    } else if (entry.name.endsWith(".html")) {
      found.push(full);
    }
  }
  return found;
}

export function analyzeHtml(route: string, html: string): AiDeliveryRow {
  const text = htmlToText(html);
  const words = text.length === 0 ? 0 : text.split(" ").length;
  return {
    route,
    bytes: Buffer.byteLength(html, "utf8"),
    words,
    content: words > 0 ? "content" : "empty",
    jsonLd: (html.match(JSON_LD) ?? []).length,
  };
}

/** Reads the HTML a build emitted and reports what a crawler that does not run JavaScript receives for each route. */
/** Whether the directory is there at all: a build for a target that renders per request never writes one. */
async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function scanAiDelivery(publicDir: string): Promise<AiDeliveryReport> {
  const files = (await collectHtml(publicDir)).sort((left, right) => left.localeCompare(right));
  const rows: AiDeliveryRow[] = [];
  for (const file of files) {
    rows.push(analyzeHtml(routeFromHtmlFile(publicDir, file), await readFile(file, "utf8")));
  }
  rows.sort((left, right) => left.route.localeCompare(right.route));
  const report: AiDeliveryReport = { rows, empty: rows.filter((row) => row.content === "empty").length };
  if (rows.length === 0) {
    report.reason = (await pathExists(publicDir))
      ? `No HTML files in ${publicDir}: the build rendered no pages`
      : `No build output at ${publicDir}: this target renders per request, so there is no build-time HTML to check`;
  }
  return report;
}

export function formatAiDeliveryReport(report: AiDeliveryReport, bypassAgents: string[] = []): string {
  const bypassNote = bypassAgents.length === 0
    ? []
    : [`[resux:geo] robots.txt cannot stop ${bypassAgents.join(", ")}: their operators document that they may not follow it.`];
  if (report.rows.length === 0) {
    // One sentence, written once: the JSON carries the same reason, so the two outputs cannot drift apart.
    return [
      `[resux:geo] ${report.reason ?? "No rendered HTML in .output/public. This target renders per request, so there is no build-time HTML to check."}`,
      ...bypassNote,
    ].join("\n");
  }
  const width = Math.max(5, ...report.rows.map((row) => row.route.length));
  const lines = [
    `${"route".padEnd(width)}  ${"bytes".padStart(8)}  ${"words".padStart(6)}  content  json-ld`,
    ...report.rows.map((row) =>
      `${row.route.padEnd(width)}  ${String(row.bytes).padStart(8)}  ${String(row.words).padStart(6)}  ${row.content.padEnd(7)}  ${row.jsonLd}`),
    "",
    report.empty === 0
      ? `[resux:geo] ${report.rows.length} page(s), all carry text in their HTML.`
      : `[resux:geo] ${report.empty} of ${report.rows.length} page(s) have no text in their HTML: a crawler that does not run JavaScript sees them empty.`,
    ...bypassNote,
  ];
  return lines.join("\n");
}
