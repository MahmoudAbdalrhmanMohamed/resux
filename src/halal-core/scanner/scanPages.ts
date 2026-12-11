import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { isMissingPathError, unreadableScanInput } from "./readErrors.js";

export function scanPages(appRoot: string): string[] {
  const pages: string[] = [];
  const dirs = [path.join(appRoot, "pages"), path.join(appRoot, "layouts")];

  for (const dir of dirs) {
    if (existsSync(dir)) {
      try {
        const files = readdirSync(dir);
        pages.push(...files.map(f => f.toLowerCase()));
      } catch (error) {
        // A folder that is not there contributes nothing. One that is there and cannot be listed would contribute
        // nothing too, and the scan would pass as if the project had no pages.
        if (isMissingPathError(error)) {
          continue;
        }
        throw unreadableScanInput(dir, "the folder could not be listed", error);
      }
    }
  }

  return pages;
}
