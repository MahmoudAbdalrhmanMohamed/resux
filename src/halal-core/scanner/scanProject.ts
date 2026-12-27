import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { scanRoutes } from "./scanRoutes.js";
import { scanPages } from "./scanPages.js";
import { scanComponents } from "./scanComponents.js";
import { scanApiRoutes } from "./scanApiRoutes.js";
import { scanMetadata } from "./scanMetadata.js";
import { scanEnvNames } from "./scanEnvNames.js";
import { scanDeclaredDependencies, scanDependencyMetadata } from "./scanDependencies.js";
import { scanTranslationCatalogs } from "./scanTranslations.js";
import { scanContentFiles, type ScanSkip } from "./scanContent.js";
import { isFrameworkGeneratedAsset } from "./frameworkAssets.js";
import type { DynamicConstructFinding } from "./dynamicConstructs.js";
import { scanDomains } from "./scanDomains.js";
import { DATA_ALLOWLIST_FILE, loadDataAllowlist, type DataAllowOutcome } from "./dataAllowlist.js";

/** A build directory as the ignore rules take it: relative, no leading `./`, no trailing slash, and never the root. */
function normalizeConfiguredBuildDir(buildDir: string | undefined): string | null {
  if (!buildDir) {
    return null;
  }
  const normalized = buildDir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "").trim();
  if (!normalized || normalized === "." || normalized.startsWith("../") || path.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}

export function getGitignoredPaths(appRoot: string): Set<string> {
  const ignored = new Set<string>();
  const gitignorePath = path.join(appRoot, ".gitignore");
  
  if (existsSync(gitignorePath)) {
    try {
      const content = readFileSync(gitignorePath, "utf8");
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
          // Preserve a leading slash so root-anchored gitignore rules stay anchored.
          const cleaned = trimmed.replace(/\/$/, "");
          if (cleaned) {
            ignored.add(cleaned);
          }
        }
      }
    } catch {
      // Ignore errors
    }
  }
  
  return ignored;
}

export interface ScanProjectOptions {
  /**
   * The build directory this project configured, relative to the app root, when the caller already resolved it. The scan
   * knows `.resux`, `.output` and `.nitro` by name; a project that builds into another directory (`.build-out`) would
   * otherwise have everything the framework emits read as if the developer wrote it - the client runtime, the server
   * bundle, the manifests - which is a review of code nobody wrote.
   */
  buildDir?: string;
  /**
   * `i18n.messages` from the project's own config, when the caller already loaded it. The translation sample reads the
   * catalogs the config names; without it the scan falls back to walking `i18n/` and `locales/` and says so.
   */
  i18nMessages?: Record<string, unknown>;
}

/** The `buildDir` a project's Nitro config names, when it names one. Nitro's output is not the resux build directory. */
function readNitroBuildDir(appRoot: string): string | null {
  for (const name of ["nitro.config.ts", "nitro.config.mjs", "nitro.config.js"]) {
    let source: string;
    try {
      source = readFileSync(path.join(appRoot, name), "utf8");
    } catch {
      continue;
    }
    const configured = /buildDir\s*:\s*["'`]([^"'`]+)["'`]/.exec(source)?.[1];
    if (configured) {
      return configured;
    }
  }
  return null;
}

export function scanProject(appRoot: string, options: ScanProjectOptions = {}) {
  const ignored = getGitignoredPaths(appRoot);
  // A build directory is excluded like a `.gitignore` entry and is not one. The scan keeps the two apart so the report
  // can say "generated output" for a folder the framework wrote and "gitignored" for one the project decided to leave
  // out, because those are different answers to "why was this not read".
  const generatedPaths: string[] = [];
  const configuredBuildDir = normalizeConfiguredBuildDir(options.buildDir);
  if (configuredBuildDir) {
    generatedPaths.push(configuredBuildDir);
  }
  // The Nitro output is a second build directory, and the source scan is what reads it when it is not excluded. Its name
  // comes from the project's own Nitro config.
  //
  // Only a build directory something declares is excluded: the default names, the resux build directory the caller
  // resolved, and the Nitro build directory the project configured. An earlier version also excluded any top-level
  // directory that had the shape of a build output - `server/index.mjs`, `server/chunks`, `prerender/index.mjs`,
  // `public/__resux` - and that skipped hand-written code: `app/server/index.mjs`, `api/server/index.mjs`,
  // `functions/prerender/index.mjs` and `src/server/chunks/x.mjs` stopped being scanned at all, which is a fail-open in a
  // scanner whose whole promise is that it cannot be got past. A directory nobody configured is scanned, and if the build
  // wrote a bundle into it the project gets a review requirement naming the file: a false positive that stops a build is
  // the safe failure here, and it is the one this pass chooses.
  const nitroBuildDir = normalizeConfiguredBuildDir(readNitroBuildDir(appRoot) ?? undefined);
  if (nitroBuildDir) {
    generatedPaths.push(nitroBuildDir);
  }
  
  const routes = scanRoutes(appRoot);
  const pages = scanPages(appRoot);
  const components = scanComponents(appRoot);
  const apiRoutes = scanApiRoutes(appRoot);
  const metadata = scanMetadata(appRoot);
  const envNames = scanEnvNames(appRoot);
  // Every declared package, from all four manifest fields, with the field it came from and whether this tree has it
  // installed: the name rules judge all of them, and the report says where each one was declared.
  const declaredDependencies = scanDeclaredDependencies(appRoot);
  const dependencies: Record<string, string> = {};
  for (const declared of declaredDependencies) {
    dependencies[declared.name] = declared.range;
  }
  // A dependency whose own manifest cannot be read would be judged by its name alone, so it is reported for review.
  const dynamicFindings: DynamicConstructFinding[] = [];
  const dependencyMetadata = scanDependencyMetadata(
    appRoot,
    (finding) => dynamicFindings.push(finding),
    declaredDependencies,
  );
  const translationScan = scanTranslationCatalogs(appRoot, { messageSources: options.i18nMessages });
  const i18nWords = translationScan.words;
  
  const allowlist = loadDataAllowlist(appRoot);
  const allowedData: DataAllowOutcome = { applied: [], rejected: [...allowlist.rejected] };
  // A valid allowlist file is owner metadata, shown in the report. Its own path and
  // reason text must not be keyword input, or a path like assets/casino.json would block the project.
  // The framework's own generated client runtime is not project text. A build that writes it into a directory the scan
  // reads - a custom build directory, or the project's own public folder - used to have its joined arrays reported as a
  // review requirement the developer could not answer. The built-output pass keeps its own exemption, so its labels and
  // its scan are unchanged.
  const scanSkips: ScanSkip[] = [];
  const contentTexts = scanContentFiles(
    appRoot,
    appRoot,
    ignored,
    allowlist.entries,
    allowedData,
    dynamicFindings,
    (text, relativePath) => (isFrameworkGeneratedAsset(relativePath) ? null : text),
    undefined,
    { skips: scanSkips, generatedPaths },
  )
    .filter((item) => !(allowlist.valid && item.file === DATA_ALLOWLIST_FILE));
  for (const entry of allowlist.entries.values()) {
    if (!allowedData.applied.some((a) => a.path === entry.path) && !allowedData.rejected.some((r) => r.path === entry.path)) {
      allowedData.rejected.push({ path: entry.path, reason: "The file was not found in the scanned project, so the entry does nothing." });
    }
  }
  const endpoints = scanDomains(contentTexts);
  
  return {
    routes,
    pages,
    components,
    apiRoutes,
    metadata,
    envNames,
    dependencies,
    declaredDependencies,
    dependencyMetadata,
    i18nWords,
    // Which catalogs the translation sample was built from, and which were found and not read: a sample with no
    // translations and no line here reads as a project with no translations, and that is a different claim.
    translationCatalogs: {
      read: translationScan.catalogsRead,
      notRead: translationScan.catalogsNotRead,
      source: translationScan.source,
    },
    contentTexts,
    endpoints,
    allowedData,
    dynamicFindings,
    scanSkips,
  };
}