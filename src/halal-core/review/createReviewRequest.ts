import { writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { scanProject } from "../scanner/scanProject.js";
import { createProjectSummary } from "../ai/createProjectSummary.js";
import type { ResuxHalalPolicy } from "../config.js";
import { resolveProjectName } from "./projectName.js";

export function createReviewRequest(
  appRoot: string,
  policy: ResuxHalalPolicy,
  outDir: string
): string {
  const scanned = scanProject(appRoot);
  const summary = createProjectSummary(scanned);

  const requestPayload = {
    // The same name the verifying side computes, so the approval the reviewer signs
    // is bound to this project and not to a page title every scaffold shares.
    projectName: resolveProjectName(appRoot, policy) || summary.projectName,
    projectType: policy.projectType || "unknown",
    description: policy.description || summary.projectDescription,
    reviewContact: policy.reviewContact || {},
    evidence: policy.evidence || [],
    projectSummary: summary,
    timestamp: new Date().toISOString()
  };

  const targetPath = path.join(outDir, "halal-review-request.json");
  writeFileSync(targetPath, JSON.stringify(requestPayload, null, 2), "utf8");

  return targetPath;
}
