import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function scanDependencies(appRoot: string): Record<string, string> {
  const pkgPath = path.join(appRoot, "package.json");
  if (!existsSync(pkgPath)) {
    return {};
  }
  
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    return {
      ...(pkg.dependencies || {}),
      ...(pkg.devDependencies || {})
    };
  } catch {
    return {};
  }
}

export interface DependencyMetadata {
  name: string;
  description: string;
  keywords: string[];
}

/**
 * Reads each installed dependency's own package.json for its description and
 * keywords, so the keyword rules can judge what a package says it is, not only
 * what it is called. Packages that are not installed are skipped.
 */
export function scanDependencyMetadata(appRoot: string): DependencyMetadata[] {
  const names = Object.keys(scanDependencies(appRoot));
  const found: DependencyMetadata[] = [];
  for (const name of names) {
    try {
      const pkgPath = path.join(appRoot, "node_modules", name, "package.json");
      if (!existsSync(pkgPath)) {
        continue;
      }
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      found.push({
        name,
        description: typeof pkg.description === "string" ? pkg.description : "",
        keywords: Array.isArray(pkg.keywords) ? pkg.keywords.filter((k: unknown) => typeof k === "string") : [],
      });
    } catch {
      // An unreadable package manifest is skipped, not fatal.
    }
  }
  return found;
}
