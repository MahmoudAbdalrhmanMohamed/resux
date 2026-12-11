import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { readScanInput, readScanInputOrNull } from "./readErrors.js";

export function scanTranslations(appRoot: string): string[] {
  const words: string[] = [];
  const i18nDir = path.join(appRoot, "i18n");

  if (!existsSync(i18nDir)) {
    return words;
  }
  const files = readScanInputOrNull(i18nDir, "the folder could not be listed", () => readdirSync(i18nDir))
    ?.filter(file => file.endsWith(".json"));
  if (!files) {
    return words;
  }
  for (const file of files) {
    const fullPath = path.join(i18nDir, file);
    const content = readScanInputOrNull(
      fullPath,
      "the translation catalog could not be read",
      () => readFileSync(fullPath, "utf8"),
    );
    if (content === null) {
      continue;
    }
    // A catalog that cannot be parsed holds words the scan never sees, so it stops the scan naming the file.
    const json = readScanInput(fullPath, "the translation catalog is not valid JSON", () => JSON.parse(content) as unknown);
    extractTranslationStrings(json, words);
  }

  return words;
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
