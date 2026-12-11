import { existsSync, readFileSync } from "node:fs";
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
import type { DynamicConstructFinding } from "./dynamicConstructs.js";
import { scanDomains } from "./scanDomains.js";
import { DATA_ALLOWLIST_FILE, loadDataAllowlist, type DataAllowOutcome } from "./dataAllowlist.js";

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

export function scanProject(appRoot: string) {
  const ignored = getGitignoredPaths(appRoot);
  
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
  const contentTexts = scanContentFiles(appRoot, appRoot, ignored, allowlist.entries, allowedData, dynamicFindings)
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