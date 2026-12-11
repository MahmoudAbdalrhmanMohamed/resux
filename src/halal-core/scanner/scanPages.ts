import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { readScanInputOrNull } from "./readErrors.js";

export function scanPages(appRoot: string): string[] {
  const pages: string[] = [];
  const dirs = [path.join(appRoot, "pages"), path.join(appRoot, "layouts")];

  for (const dir of dirs) {
    if (existsSync(dir)) {
      // A folder that is not there contributes nothing. One that is there and cannot be listed would contribute
      // nothing too, and the scan would pass as if the project had no pages.
      const files = readScanInputOrNull(dir, "the folder could not be listed", () => readdirSync(dir));
      if (!files) {
        continue;
      }
      pages.push(...files.map(f => f.toLowerCase()));
    }
  }

  return pages;
}
