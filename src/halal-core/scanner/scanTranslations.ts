import { readFileSync } from "node:fs";
import path from "node:path";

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
}

function unreadCatalogReason(extension: string): string | null {
  const unparsed = UNPARSED_CATALOG_EXTENSIONS.get(extension);
  if (unparsed) {
    return unparsed;
  }
  return MODULE_CATALOG_EXTENSIONS.has(extension) ? MODULE_CATALOG_REASON : null;
}

/**
 * Every translation string the project's catalogs hold, plus what the scan read and what it did not.
 *
 * The words feed the human review sample, not a rule: the content scan already keyword-checks every catalog file as
 * text. What this scan adds is the sample's translation list, and a sample that listed nothing because it looked in
 * the wrong folder was a claim about the project that was not true.
 */
export function scanTranslationCatalogs(appRoot: string): TranslationScanResult {
  const words: string[] = [];
  const catalogsRead: string[] = [];
  const catalogsNotRead: TranslationCatalogNotRead[] = [];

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

  return { words, catalogsRead, catalogsNotRead };
}

/** The catalog words alone, for callers that only want the strings. */
export function scanTranslations(appRoot: string): string[] {
  return scanTranslationCatalogs(appRoot).words;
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
