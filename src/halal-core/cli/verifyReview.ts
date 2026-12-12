import { verifyReviewApproval } from "../review/verifyReviewApproval.js";
import { scanProject } from "../scanner/scanProject.js";
import { evaluateRules } from "../rules/defaultBlockedRules.js";
import { loadProjectPolicy } from "../config.js";
import { resolveProjectName } from "../review/projectName.js";
import { createReviewEvidenceHash } from "../review/signedReviewFile.js";

export async function runHalalVerifyReview(appRoot: string): Promise<boolean> {
  const policy = await loadProjectPolicy(appRoot);
  const scanned = scanProject(appRoot);
  const report = evaluateRules(scanned, policy);

  // Bound the same way the build guard binds it, or this command can never verify an approval it should accept.
  const check = verifyReviewApproval(appRoot, report.status, {
    projectName: resolveProjectName(appRoot, policy),
    evidenceHash: createReviewEvidenceHash(report),
  });
  if (check.approved) {
    console.log("\x1b[32m[resux-halal-core] Review approval verified successfully.\x1b[0m");
    return true;
  } else {
    console.error(`\x1b[31m[resux-halal-core] Review approval verification failed: ${check.reason}\x1b[0m`);
    return false;
  }
}
