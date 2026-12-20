import path from "node:path";
import { scanProject } from "../scanner/scanProject.js";
import { evaluateRules } from "../rules/defaultBlockedRules.js";
import { i18nMessageSourcesFromConfig, loadProjectPolicy } from "../config.js";
import { formatTerminalReport } from "../report/formatTerminalReport.js";
import { verifyReviewApproval } from "../review/verifyReviewApproval.js";
import { resolveProjectName } from "../review/projectName.js";
import { createReviewEvidenceHash } from "../review/signedReviewFile.js";

export async function runHalalCheck(appRoot: string, outDir: string): Promise<boolean> {
  let mainConfig: Record<string, any> = {};
  const policy = await loadProjectPolicy(appRoot, { captureMainConfig: (config) => { mainConfig = config; } });
  const scanned = scanProject(appRoot, {
    buildDir: path.relative(appRoot, outDir),
    i18nMessages: i18nMessageSourcesFromConfig(mainConfig),
  });
  const report = evaluateRules(scanned, policy);

  let verified = true;
  let reviewMsg = "";

  if (report.status === "review_required") {
    // The same two values the build guard passes, computed the same way, so a project the guard accepts is a project
    // this command accepts. Without them verification refuses with "requires the current project name" and no
    // approval can ever be honoured from here.
    const checkReview = verifyReviewApproval(appRoot, report.status, {
      projectName: resolveProjectName(appRoot, policy),
      evidenceHash: createReviewEvidenceHash(report),
    });
    if (checkReview.approved) {
      report.status = "allowed"; // Upgraded since review is approved!
      report.recommendedAction = "Review approval verified. Project build allowed.";
    } else {
      verified = false;
      reviewMsg = checkReview.reason || "Review approval required.";
    }
  } else if (report.status === "blocked") {
    verified = false;
  }

  const output = formatTerminalReport(report);
  console.log(output);

  if (!verified) {
    if (reviewMsg) {
      console.error(`\x1b[31m[resux-halal-core] Compliance check failed: ${reviewMsg}\x1b[0m`);
    }
    return false;
  }

  return true;
}
