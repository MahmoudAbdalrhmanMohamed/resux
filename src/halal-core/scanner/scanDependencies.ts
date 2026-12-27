import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describeInstalledPath, resolveInstalledPackage } from "../../installed-package.js";

/** The manifest fields a declared package can come from, in the order npm gives them precedence. */
export type DependencyField = "dependencies" | "optionalDependencies" | "devDependencies" | "peerDependencies";

const DEPENDENCY_FIELDS: DependencyField[] = [
  "dependencies",
  "optionalDependencies",
  "devDependencies",
  "peerDependencies",
];

export interface DeclaredDependency {
  name: string;
  range: string;
  /** The manifest field the package was declared in. A package declared twice is recorded once, in the first field. */
  field: DependencyField;
  /**
   * Whether this tree has the package installed, which is also what decides whether it can ship here: an
   * optionalDependency that is not installed for this platform is declared and does not install. A package whose
   * installed manifest cannot be read counts as installed - it is there - and the scan reports that separately.
   */
  installed: boolean;
}

function readManifest(appRoot: string): Record<string, unknown> {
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

  return manifest as Record<string, unknown>;
}

/**
 * Every package the project declares, from all four manifest fields, with the field it came from and whether this tree
 * has it installed.
 *
 * dependencies and devDependencies were the only fields read here, so a package declared in optionalDependencies or
 * peerDependencies was judged neither by its name nor by its metadata. That was a real hole rather than a theoretical
 * one: an optionalDependency does install on the platforms it supports, so it can ship. peerDependencies are a contract
 * for the consumer rather than something this build installs, and they are judged too, because a declared package is
 * one you would ship wherever it does install. The field and the installed flag are recorded so a package that never
 * installs here - fsevents on Linux is the example - reads as what it is instead of as an invisible failure.
 */
export function scanDeclaredDependencies(appRoot: string): DeclaredDependency[] {
  const pkg = readManifest(appRoot);
  const declared: DeclaredDependency[] = [];
  const seen = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const block = pkg[field];
    if (block === null || typeof block !== "object" || Array.isArray(block)) {
      continue;
    }
    for (const [name, range] of Object.entries(block as Record<string, unknown>)) {
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      declared.push({
        name,
        range: typeof range === "string" ? range : "",
        field,
        installed: resolveInstalledPackage(appRoot, name).status !== "absent",
      });
    }
  }
  return declared;
}

/** The declared packages as a name-to-range map, the shape the name rules and the report counts read. */
export function scanDependencies(appRoot: string): Record<string, string> {
  const dependencies: Record<string, string> = {};
  for (const declared of scanDeclaredDependencies(appRoot)) {
    dependencies[declared.name] = declared.range;
  }
  return dependencies;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface DependencyMetadata {
  name: string;
  /** The manifest field the package was declared in, so a report says where a match came from. */
  field: DependencyField;
  /** Whether this tree has the package installed, and so whether it can ship on this platform. */
  installed: boolean;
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
  declared: DeclaredDependency[] = scanDeclaredDependencies(appRoot),
): DependencyMetadata[] {
  const names = declared.map((dependency) => dependency.name);
  const byName = new Map(declared.map((dependency) => [dependency.name, dependency]));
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
      field: byName.get(name)?.field ?? "dependencies",
      installed: true,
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
