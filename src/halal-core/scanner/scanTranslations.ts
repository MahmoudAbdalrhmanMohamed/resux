import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readScanInput } from "./readErrors.js";
import { walkFiles } from "./walkFiles.js";
import { compareCodeUnits } from "../../core/text.js";

/**
 * The folders the framework puts translation catalogs in. `locales/` is the layout `create-resuxjs` writes and the
 * layout the i18n guide and the i18n reference show (`messages: { en: './locales/en.json' }`); `i18n/` is the folder
 * this scan read first and projects keep using. Both are read, nested folders included, because the i18n module takes
 * a catalog path and does not care how deep the file sits.
 */
const CATALOG_DIRECTORIES = ["i18n", "locales"] as const;

/**
 * A file in a catalog folder that is not a format `resuxjs/i18n` parses. It is named in the report rather than passed
 * over: a project with `locales/en.po` used to get a translation sample with nothing in it from that file and no line
 * saying so, and an empty sample reads as "this project has no translations".
 */
const UNPARSED_CATALOG_EXTENSIONS = new Map<string, string>([
  [".yaml", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".yml", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".po", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".pot", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".xliff", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".xlf", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".arb", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".toml", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".properties", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".ftl", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".json5", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
  [".jsonc", "not a format the i18n module parses: it loads JSON catalogs and JS/TS modules"],
]);

/**
 * A JS/TS module catalog: the i18n module imports it, so it is a catalog the framework supports, but its message
 * strings are not literals this scan can list. Its source is keyword-checked with every other project file, which is
 * why it is recorded as "not in the translation sample" rather than as unread.
 */
const MODULE_CATALOG_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs", ".mts", ".cts", ".tsx", ".jsx"]);
const MODULE_CATALOG_REASON =
  "a JS/TS module catalog: its source is keyword-checked with the rest of the project, but its message strings are not extracted for the translation sample";

export interface TranslationCatalogNotRead {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  reason: string;
}

export interface TranslationScanResult {
  words: string[];
  /** Catalog files whose strings are in `words`, relative to the project root. */
  catalogsRead: string[];
  /** Catalog files the scan found in a catalog folder and did not extract strings from, with the reason. */
  catalogsNotRead: TranslationCatalogNotRead[];
  /**
   * Where the list of catalogs came from: the project's own `i18n.messages` (`config`), or the `i18n/` and `locales/`
   * walk this scan ran because the config named no sources (`fallback`). A reviewer has to be able to tell a list the
   * app's config produced from one this scan guessed at, because only the first is a claim about what the app loads.
   */
  source: TranslationCatalogSource;
}

export type TranslationCatalogSource = "config" | "fallback";

export interface TranslationScanOptions {
  /**
   * `i18n.messages` from the project's own config, as the config loader evaluated it. The i18n module resolves each
   * locale's source itself (`src/i18n/index.ts`), so this scan reads the same entries rather than guessing at folders:
   * a path string, a `file://` URL, a loader function, or an object of messages.
   */
  messageSources?: Record<string, unknown>;
}

function unreadCatalogReason(extension: string): string | null {
  const unparsed = UNPARSED_CATALOG_EXTENSIONS.get(extension);
  if (unparsed) {
    return unparsed;
  }
  return MODULE_CATALOG_EXTENSIONS.has(extension) ? MODULE_CATALOG_REASON : null;
}

/** The `import("...")` specifier a loader function was written with, or null when it cannot be read statically. */
function specifierFromLoader(loader: (...args: unknown[]) => unknown): string | null {
  let source: string;
  try {
    source = Function.prototype.toString.call(loader);
  } catch {
    return null;
  }
  const match = /import\s*\(\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`)\s*\)/.exec(source);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
}

/**
 * A catalog path as the project sees it, or null when it resolves outside the project root.
 *
 * A query string or a hash on the specifier is not part of the file: the i18n module strips both before it decides
 * whether the path is JSON and before it reads it (`src/i18n/index.ts`, `absolute.split("?")[0].split("#")[0]`), so
 * `./locales/en.json?v=1` is a catalog the app really loads. Reading the raw specifier here would call that path a
 * format this scan does not read - a false reason - and the catalog's strings would be missing from the sample.
 */
function toProjectPath(appRoot: string, specifier: string): { relative: string; absolute: string } | null {
  let candidate = specifier.split("?")[0].split("#")[0];
  if (candidate.startsWith("file://")) {
    try {
      candidate = fileURLToPath(candidate);
    } catch {
      return null;
    }
  }
  const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(appRoot, candidate);
  const relative = path.relative(appRoot, absolute).replace(/\\/g, "/");
  if (!relative || relative === ".." || relative.startsWith("../")) {
    return null;
  }
  return { relative, absolute };
}

/** Reads one catalog the config named: strings from a JSON file, and a named reason for anything it cannot read. */
function readConfiguredCatalog(
  appRoot: string,
  label: string,
  specifier: string,
  result: TranslationScanResult,
): void {
  const resolved = toProjectPath(appRoot, specifier);
  if (!resolved) {
    result.catalogsNotRead.push({
      path: specifier,
      reason: `${label} names a path outside the project root, so this scan did not read it`,
    });
    return;
  }
  const extension = path.extname(resolved.relative).toLowerCase();
  if (extension === ".json") {
    if (!existsSync(resolved.absolute)) {
      result.catalogsNotRead.push({
        path: resolved.relative,
        reason: `${label} names this catalog and the file is not there`,
      });
      return;
    }
    const content = readScanInput(
      resolved.absolute,
      "the translation catalog could not be read",
      () => readFileSync(resolved.absolute, "utf8"),
    );
    const json = readScanInput(
      resolved.absolute,
      "the translation catalog is not valid JSON",
      () => JSON.parse(content) as unknown,
    );
    extractTranslationStrings(json, result.words);
    result.catalogsRead.push(resolved.relative);
    return;
  }
  result.catalogsNotRead.push({
    path: resolved.relative,
    reason: unreadCatalogReason(extension) ?? `${label} names a format this scan does not read`,
  });
}

/**
 * Every translation string the project's catalogs hold, plus what the scan read and what it did not.
 *
 * The words feed the human review sample, not a rule: the content scan already keyword-checks every catalog file as
 * text. What this scan adds is the sample's translation list, and a sample that listed nothing because it looked in
 * the wrong folder was a claim about the project that was not true.
 */
export function scanTranslationCatalogs(
  appRoot: string,
  options: TranslationScanOptions = {},
): TranslationScanResult {
  const result: TranslationScanResult = { words: [], catalogsRead: [], catalogsNotRead: [], source: "config" };
  const messageSources = options.messageSources && typeof options.messageSources === "object"
    ? options.messageSources
    : undefined;
  const configured = messageSources ? Object.entries(messageSources) : [];
  if (configured.length > 0) {
    // The config named the sources, so they are the answer. Walking a folder instead would present a catalog the app
    // never loads as its translations, and leave the one it does load out - the two wrong claims this scan made before
    // it read the config at all.
    for (const [locale, source] of configured.sort(([left], [right]) => compareCodeUnits(left, right))) {
      const label = `i18n.messages.${locale}`;
      if (typeof source === "string") {
        readConfiguredCatalog(appRoot, label, source, result);
        continue;
      }
      if (typeof source === "function") {
        const specifier = specifierFromLoader(source as (...args: unknown[]) => unknown);
        if (specifier) {
          readConfiguredCatalog(appRoot, label, specifier, result);
        } else {
          result.catalogsNotRead.push({
            path: label,
            reason: "a loader function whose catalog path cannot be read without running it",
          });
        }
        continue;
      }
      if (source !== null && typeof source === "object" && !Array.isArray(source)) {
        extractTranslationStrings(source, result.words);
        result.catalogsRead.push(`inline messages in resux.config (${locale})`);
        continue;
      }
      result.catalogsNotRead.push({
        path: label,
        reason: "not a path, a loader function or an object of messages",
      });
    }
    return result;
  }

  // No source in the config: fall back to the folders the scaffolder writes and the guide shows, and say so, because
  // this list is a guess at the project's catalogs rather than the project's own answer.
  result.source = "fallback";
  const words = result.words;
  const catalogsRead = result.catalogsRead;
  const catalogsNotRead = result.catalogsNotRead;

  const catalogFiles: string[] = [];
  for (const directory of CATALOG_DIRECTORIES) {
    // A folder that is not there contributes nothing; a folder that is there and cannot be listed stops the scan
    // naming it, because every catalog inside it would go unread.
    for (const relative of walkFiles(path.join(appRoot, directory))) {
      catalogFiles.push(`${directory}/${relative}`);
    }
  }
  // Directory order differs between platforms and file systems, and the report is easier to compare when it does not.
  catalogFiles.sort(compareCodeUnits);

  for (const relativePath of catalogFiles) {
    const fullPath = path.join(appRoot, ...relativePath.split("/"));
    const extension = path.extname(relativePath).toLowerCase();

    if (extension === ".json") {
      const content = readScanInput(
        fullPath,
        "the translation catalog could not be read",
        () => readFileSync(fullPath, "utf8"),
      );
      // A catalog that cannot be parsed holds words the scan never sees, so it stops the scan naming the file.
      const json = readScanInput(fullPath, "the translation catalog is not valid JSON", () => JSON.parse(content) as unknown);
      extractTranslationStrings(json, words);
      catalogsRead.push(relativePath);
      continue;
    }

    const reason = unreadCatalogReason(extension);
    if (reason) {
      catalogsNotRead.push({ path: relativePath, reason });
    }
  }

  return result;
}

/** The catalog words alone, for callers that only want the strings. */
export function scanTranslations(appRoot: string, options: TranslationScanOptions = {}): string[] {
  return scanTranslationCatalogs(appRoot, options).words;
}

// Simple search for raw translation strings.
function extractTranslationStrings(value: unknown, words: string[]): void {
  if (typeof value === "string") {
    words.push(value);
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value)) {
      extractTranslationStrings((value as Record<string, unknown>)[key], words);
    }
  }
}
