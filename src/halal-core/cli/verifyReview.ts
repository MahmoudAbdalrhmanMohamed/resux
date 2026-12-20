import { verifyReviewApproval } from "../review/verifyReviewApproval.js";
import { scanProject } from "../scanner/scanProject.js";
import { evaluateRules } from "../rules/defaultBlockedRules.js";
import { i18nMessageSourcesFromConfig, loadProjectPolicy } from "../config.js";
import { resolveProjectName } from "../review/projectName.js";
import { createReviewEvidenceHash } from "../review/signedReviewFile.js";
import { resolveScanBuildDir } from "../scanOptions.js";

export async function runHalalVerifyReview(appRoot: string, outDir?: string): Promise<boolean> {
  let mainConfig: Record<string, any> = {};
  const policy = await loadProjectPolicy(appRoot, { captureMainConfig: (config) => { mainConfig = config; } });
  // The evidence hash binds an approval to a scan, so this command has to scan the tree the build guard and `check`
  // scan. Reading the build output here produced a different hash - and a different verdict - for the same project.
  const scanned = scanProject(appRoot, {
    buildDir: resolveScanBuildDir(appRoot, outDir),
    i18nMessages: i18nMessageSourcesFromConfig(mainConfig),
  });
  const report = evaluateRules(scanned, policy);

  // A project the scan allows needs no approval, and there is no approval file to verify for it. Saying "verified" here
  // claimed a check that never happened: the person reading it believed a signed approval had been honoured.
  if (report.status === "allowed" || report.status === "warning") {
    console.log(`\x1b[32m[resux-halal-core] No review approval is needed: this project's status is ${report.status}.\x1b[0m`);
    return true;
  }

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
