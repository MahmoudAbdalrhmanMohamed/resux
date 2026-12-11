import { readdirSync, statSync } from "node:fs";
import path from "node:path";

// Every file under root, as a path relative to root with forward slashes, in directory order. Two scanners read a
// project folder the same way and each carried its own copy of this walk; the recursion lives here now, and each
// scanner keeps only the rule that decides which of these paths it wants.
//
// The two failure branches are the behaviour the copies already had: a folder that cannot be listed contributes
// nothing, and an entry that cannot be read is skipped. Both are silent here because that is what the scanners did
// before this file existed; the caller that must stop the scan instead reads through readScanInput.
export function walkFiles(root: string): string[] {
  const found: string[] = [];
  const traverse = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry);
      let stats;
      try {
        stats = statSync(fullPath);
      } catch {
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
