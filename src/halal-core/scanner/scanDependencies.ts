import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describeInstalledPath, resolveInstalledPackage } from "../../installed-package.js";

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
 *
 * The reporter is optional because there is exactly one production caller, `scanProject`, which always passes it.
 * If a second caller is added, make it required, or add a test that fails when a caller omits it: an unreported
 * manifest failure is a package judged by its name alone, which is the silent pass this reporter exists to stop.
 */
export function scanDependencyMetadata(
  appRoot: string,
  onUnreadableManifest?: (finding: { file: string; construct: string; snippet: string }) => void,
): DependencyMetadata[] {
  const names = Object.keys(scanDependencies(appRoot));
  const found: DependencyMetadata[] = [];
  for (const name of names) {
    // The manifest is read where the install is, not where the app root says it should be: npm hoists a package to the
    // nearest node_modules above the app, and a hoisted dependency read from the app-root path looks uninstalled - so it
    // is judged by its name alone, and a description that says what the rules refuse never reaches them.
    const installed = resolveInstalledPackage(appRoot, name);
    // Not installed is not the same as installed and unreadable: there is nothing to judge, so it is skipped.
    if (installed.status === "absent") {
      continue;
    }
    if (installed.status === "unreadable") {
      // The failure is in a third-party install, not in the project, so it does not stop the build. It does mean this
      // package would be judged by its name alone, which a person has to see.
      onUnreadableManifest?.({
        file: installed.manifestPath
          ? describeInstalledPath(appRoot, installed.manifestPath)
          : path.posix.join("node_modules", name, "package.json"),
        construct: "dependency manifest the scanner could not read",
        snippet: describeError(installed.error),
      });
      continue;
    }
    const pkgPath = path.join(installed.root, "package.json");
    let pkg: { description?: unknown; keywords?: unknown };
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch (error) {
      onUnreadableManifest?.({
        file: describeInstalledPath(appRoot, pkgPath),
        construct: "dependency manifest the scanner could not read",
        snippet: describeError(error),
      });
      continue;
    }
    found.push({
      name,
      description: typeof pkg.description === "string" ? pkg.description : "",
      keywords: Array.isArray(pkg.keywords) ? pkg.keywords.filter((k: unknown) => typeof k === "string") : [],
    });
  }
  // A project whose dependencies could not be read at all is judged by names alone, and that is a weaker gate: a
  // description or a keyword the rules refuse is never seen. Yarn PnP is the layout that produces this - it keeps
  // packages outside node_modules and resolves them through its own loader - and it is worth one line, because the
  // report that follows looks exactly like a clean one.
  if (names.length > 0 && found.length === 0) {
    console.warn(
      `[resux-halal-core] No dependency manifest could be read for ${appRoot}: ${names.length} declared `
        + `dependenc${names.length === 1 ? "y is" : "ies are"} judged by name alone, so a description or keyword the `
        + "rules refuse is not seen and the halal report is weaker than it looks. A Yarn PnP install reads this way, "
        + "because its packages are not under node_modules. Install with node_modules, or vendor each dependency's "
        + "metadata, if this report has to be complete.",
    );
  }
  return found;
}
