import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { scanProject } from "../scanner/scanProject.js";
import { createReviewSample } from "./createReviewSample.js";
import type { ResuxHalalPolicy } from "../config.js";
import { resolveProjectName } from "./projectName.js";
import { resolveScanBuildDir } from "../scanOptions.js";

export function createReviewRequest(
  appRoot: string,
  policy: ResuxHalalPolicy,
  outDir: string,
  /** `i18n.messages` from the config the caller already loaded, so the sample reads the app's own catalogs. */
  i18nMessages?: Record<string, unknown>,
): string {
  // What a reviewer is asked to read is the project's own sources, the same tree the build guard scans: its build
  // directory is output the framework wrote, and sending it read as project code nobody reviewed.
  const scanned = scanProject(appRoot, {
    buildDir: resolveScanBuildDir(appRoot, outDir),
    i18nMessages,
  });
  const summary = createReviewSample(scanned);

  const requestPayload = {
    // The same name the verifying side computes, so the approval the reviewer signs
    // is bound to this project and not to a page title every scaffold shares.
    projectName: resolveProjectName(appRoot, policy) || summary.projectName,
    projectType: policy.projectType || "unknown",
    description: policy.description || summary.projectDescription,
    reviewContact: policy.reviewContact || {},
    evidence: policy.evidence || [],
    // A sample, and named one: the request used to carry it as `projectSummary`, which reads as a description of the
    // whole project rather than the part of it a reviewer is being shown.
    projectSample: summary,
    timestamp: new Date().toISOString()
  };

  const targetPath = path.join(outDir, "halal-review-request.json");
  // The project that most needs a review request is the one that has just been scanned for the first time, and it has
  // no build directory yet: the request used to die here with ENOENT. The report creates the directory it writes into,
  // and the request is written beside the report, so it creates it the same way.
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, JSON.stringify(requestPayload, null, 2), "utf8");

  return targetPath;
}
