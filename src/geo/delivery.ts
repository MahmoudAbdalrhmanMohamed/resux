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

/**
 * A report with pages in it. There is nothing to explain, so it carries no reason: a reason beside rows would be a
 * sentence about nothing, and a consumer would start reading it.
 */
export interface AiDeliveryReportWithRows {
  rows: [AiDeliveryRow, ...AiDeliveryRow[]];
  empty: number;
  reason?: never;
}

/**
 * A report with no pages at all. It always says why, because "there was nothing to check" and "the pages were checked
 * and came back empty" are different answers that used to look identical in the JSON.
 */
export interface AiDeliveryReportEmpty {
  rows: [];
  empty: 0;
  reason: string;
}

/**
 * The report is a union on its rows rather than one interface with an optional reason. A hand-built empty report used to
 * compile and then throw at format time; the shape a caller cannot produce is the shape it cannot get wrong, so an empty
 * report has to name its reason at the call site or not typecheck at all.
 */
export type AiDeliveryReport = AiDeliveryReportWithRows | AiDeliveryReportEmpty;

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
  const [first, ...rest] = rows;
  if (!first) {
    return {
      rows: [],
      empty: 0,
      reason: (await pathExists(publicDir))
        ? `No HTML files in ${publicDir}: the build rendered no pages.`
        : `No build output at ${publicDir}: this target renders per request, so there is no build-time HTML to check.`,
    };
  }
  return { rows: [first, ...rest], empty: rows.filter((row) => row.content === "empty").length };
}

export function formatAiDeliveryReport(report: AiDeliveryReport, bypassAgents: string[] = []): string {
  const bypassNote = bypassAgents.length === 0
    ? []
    : [`[resux:geo] robots.txt cannot stop ${bypassAgents.join(", ")}: their operators document that they may not follow it.`];
  if (report.rows.length === 0) {
    // The sentence lives in the report, not here: `scanAiDelivery` writes it once and the JSON carries the same string,
    // so a formatter copy would be a second sentence for one situation. The union makes `reason` required on this shape;
    // the check is a belt for a caller that reached this without types.
    const reason = report.reason;
    if (!reason) {
      throw new Error("an AI delivery report with no rows must carry a reason");
    }
    return [`[resux:geo] ${reason}`, ...bypassNote].join("\n");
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
