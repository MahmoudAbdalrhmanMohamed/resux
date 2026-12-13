import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { scanRoutes } from "./scanRoutes.js";
import { scanPages } from "./scanPages.js";
import { scanComponents } from "./scanComponents.js";
import { scanApiRoutes } from "./scanApiRoutes.js";
import { scanMetadata } from "./scanMetadata.js";
import { scanEnvNames } from "./scanEnvNames.js";
import { scanDependencies, scanDependencyMetadata } from "./scanDependencies.js";
import { scanTranslations } from "./scanTranslations.js";
import { scanContentFiles } from "./scanContent.js";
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
}

/**
 * Whether a top-level directory holds what a build writes, whatever it is called. A build directory is not always
 * `.resux` or `.output`: Nitro takes its own `buildDir`, and a project that sets `.build-out` there got the prerender
 * bundle the build wrote there read as if the developer had typed it - nitropack's own joined arrays and
 * `String.fromCharCode` came back as review requirements on code nobody wrote, and build and dev then refused each other.
 * The names are a fallback, not the rule: the shape is.
 */
function looksLikeBuildOutput(appRoot: string, name: string): boolean {
  if (SOURCE_DIR_NAMES.has(name)) {
    return false;
  }
  const dir = path.join(appRoot, name);
  return existsSync(path.join(dir, "server", "index.mjs"))
    || existsSync(path.join(dir, "server", "chunks"))
    || existsSync(path.join(dir, "prerender", "index.mjs"))
    || existsSync(path.join(dir, "public", "__resux"));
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

/** The directories a project's own source lives in, which are never a build output whatever they contain. */
const SOURCE_DIR_NAMES = new Set([
  "pages",
  "components",
  "layouts",
  "server",
  "plugins",
  "middleware",
  "islands",
  "composables",
  "utils",
  "shared",
  "public",
  "assets",
  "types",
  "tests",
]);

export function scanProject(appRoot: string, options: ScanProjectOptions = {}) {
  const ignored = getGitignoredPaths(appRoot);
  const configuredBuildDir = normalizeConfiguredBuildDir(options.buildDir);
  if (configuredBuildDir) {
    ignored.add(configuredBuildDir);
  }
  // The Nitro output is a second build directory, and the source scan is what reads it when it is not excluded. Its name
  // comes from the project's own Nitro config; a directory that has the shape of a build output is excluded as well, so
  // a name this list has never heard of is not read as source.
  const nitroBuildDir = normalizeConfiguredBuildDir(readNitroBuildDir(appRoot) ?? undefined);
  if (nitroBuildDir) {
    ignored.add(nitroBuildDir);
  }
  for (const entry of readdirSync(appRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && looksLikeBuildOutput(appRoot, entry.name)) {
      ignored.add(entry.name);
    }
  }
  
  const routes = scanRoutes(appRoot);
  const pages = scanPages(appRoot);
  const components = scanComponents(appRoot);
  const apiRoutes = scanApiRoutes(appRoot);
  const metadata = scanMetadata(appRoot);
  const envNames = scanEnvNames(appRoot);
  const dependencies = scanDependencies(appRoot);
  // A dependency whose own manifest cannot be read would be judged by its name alone, so it is reported for review.
  const dynamicFindings: DynamicConstructFinding[] = [];
  const dependencyMetadata = scanDependencyMetadata(appRoot, (finding) => dynamicFindings.push(finding));
  const i18nWords = scanTranslations(appRoot);
  
  const allowlist = loadDataAllowlist(appRoot);
  const allowedData: DataAllowOutcome = { applied: [], rejected: [...allowlist.rejected] };
  // A valid allowlist file is owner metadata, shown in the report. Its own path and
  // reason text must not be keyword input, or a path like assets/casino.json would block the project.
  // The framework's own generated client runtime is not project text. A build that writes it into a directory the scan
  // reads - a custom build directory, or the project's own public folder - used to have its joined arrays reported as a
  // review requirement the developer could not answer. The built-output pass keeps its own exemption, so its labels and
  // its scan are unchanged.
  const contentTexts = scanContentFiles(
    appRoot,
    appRoot,
    ignored,
    allowlist.entries,
    allowedData,
    dynamicFindings,
    (text, relativePath) => (isFrameworkGeneratedAsset(relativePath) ? null : text),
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
    dependencyMetadata,
    i18nWords,
    contentTexts,
    endpoints,
    allowedData,
    dynamicFindings,
  };
}