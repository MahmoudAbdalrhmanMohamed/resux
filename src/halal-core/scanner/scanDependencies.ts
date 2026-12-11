import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function scanDependencies(appRoot: string): Record<string, string> {
  const pkgPath = path.join(appRoot, "package.json");
  if (!existsSync(pkgPath)) {
    return {};
  }

  let raw: string;
  try {
    raw = readFileSync(pkgPath, "utf8");
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${pkgPath}: the manifest could not be read (${describeError(error)}). `
      + "Halal Core does not scan a project whose dependencies it cannot see.",
    );
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${pkgPath}: the manifest is not valid JSON (${describeError(error)}). `
      + "Halal Core does not scan a project whose dependencies it cannot see.",
    );
  }

  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${pkgPath}: the manifest does not hold a JSON object. `
      + "Halal Core does not scan a project whose dependencies it cannot see.",
    );
  }

  const pkg = manifest as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  return {
    ...(pkg.dependencies || {}),
    ...(pkg.devDependencies || {}),
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
