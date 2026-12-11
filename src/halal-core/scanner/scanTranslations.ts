import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { isMissingPathError, unreadableScanInput } from "./readErrors.js";

export function scanTranslations(appRoot: string): string[] {
  const words: string[] = [];
  const i18nDir = path.join(appRoot, "i18n");

  if (existsSync(i18nDir)) {
    try {
      let files: string[];
      try {
        files = readdirSync(i18nDir).filter(f => f.endsWith(".json"));
      } catch (error) {
        if (isMissingPathError(error)) {
          return words;
        }
        throw unreadableScanInput(i18nDir, "the folder could not be listed", error);
      }
      for (const file of files) {
        const fullPath = path.join(i18nDir, file);
        let content: string;
        try {
          content = readFileSync(fullPath, "utf8");
        } catch (error) {
          if (isMissingPathError(error)) {
            continue;
          }
          throw unreadableScanInput(fullPath, "the translation catalog could not be read", error);
        }
        // Simple search for raw translation strings
        let json: unknown;
        try {
          json = JSON.parse(content);
        } catch (error) {
          // A catalog that cannot be parsed holds words the scan never sees, so it stops the scan naming the file.
          throw unreadableScanInput(fullPath, "the translation catalog is not valid JSON", error);
        }
        const extractStrings = (obj: any) => {
          if (typeof obj === "string") {
            words.push(obj);
          } else if (typeof obj === "object" && obj !== null) {
            for (const key of Object.keys(obj)) {
              extractStrings(obj[key]);
            }
          }
        };
        extractStrings(json);
      }
    } catch (error) {
      if (isMissingPathError(error)) {
        return words;
      }
      throw error;
    }
  }

  return words;
}
