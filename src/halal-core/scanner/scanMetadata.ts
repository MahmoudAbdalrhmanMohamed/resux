import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface ScanMetadataResult {
  title?: string;
  description?: string;
  meta?: Record<string, string>;
}

export function scanMetadata(appRoot: string): ScanMetadataResult {
  const result: ScanMetadataResult = { meta: {} };

  // Check common files for SEO metadata
  const possibleFiles = [
    path.join(appRoot, "app.config.ts"),
    path.join(appRoot, "app.config.js"),
    path.join(appRoot, "resux.config.ts"),
    path.join(appRoot, "resux.config.js"),
  ];

  for (const file of possibleFiles) {
    if (existsSync(file)) {
      try {
        const content = readFileSync(file, "utf8");
        // Simple regex search for titles/descriptions
        const titleMatch = content.match(/title:\s*["']([^"']+)["']/);
        if (titleMatch && titleMatch[1]) {
          result.title = titleMatch[1];
        }
        const descMatch = content.match(/description:\s*["']([^"']+)["']/);
        if (descMatch && descMatch[1]) {
          result.description = descMatch[1];
        }
      } catch {
        // A config that exists and cannot be read is not reported from here, because this reader only extracts a title
        // and a description for the rules to look at. The reader that decides the build's fate is loadProjectPolicy in
        // ../config.ts, which throws for a config it cannot load (see the comment there), so an unreadable config fails
        // the build before its metadata could matter. Checked rather than assumed: with the config gitignored so the
        // content scanner skips it too, scanProject returns no title and no throw, and the build refuses later.
      }
    }
  }

  return result;
}
