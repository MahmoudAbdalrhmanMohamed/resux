import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import { readScanInputOrNull } from "./readErrors.js";

// Every file under root, as a path relative to root with forward slashes, in directory order. Two scanners read a
// project folder the same way and each carried its own copy of this walk; the recursion lives here now, and each
// scanner keeps only the rule that decides which of these paths it wants.
//
// A folder that is not there contributes nothing. A folder that is there and cannot be listed stops the scan naming
// it, because every file inside it would go unscanned and the rules would pass having judged nothing.
export function walkFiles(root: string): string[] {
  const found: string[] = [];
  const traverse = (dir: string): void => {
    const entries = readScanInputOrNull(dir, "the folder could not be listed", () => readdirSync(dir));
    if (!entries) {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry);
      const stats = readScanInputOrNull(fullPath, "the entry could not be read", () => statSync(fullPath));
      if (!stats) {
        continue;
      }
      if (stats.isDirectory()) {
        traverse(fullPath);
      } else if (stats.isFile()) {
        found.push(path.relative(root, fullPath).replace(/\\/g, "/"));
      }
    }
  };
  traverse(root);
  return found;
}
