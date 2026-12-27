import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { evaluateRules } from "../rules/defaultBlockedRules.js";
import {
  generateReportChecksum,
  generateReportSignature,
} from "./signReport.js";
import { applySecondOpinion, type SecondOpinionOutcome } from "../ai/secondOpinion.js";
import { clearUnscannedMarker } from "./unscannedMarker.js";
import type { HalalCheckResult } from "../status.js";
import type { ResuxHalalPolicy } from "../config.js";

export interface GenerateHalalReportOptions {
  requireAuthenticated?: boolean;
  /**
   * Record in the signed report that this build required an authenticated report. Defaults to
   * `requireAuthenticated`: a secret can be configured for a build that does not require authentication, and that
   * artifact stays escapable at start with RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT.
   */
  recordAuthenticationRequirement?: boolean;
  signingSecret?: string;
  secondOpinion?: SecondOpinionOutcome | null;
}

export function generateHalalReport(
  scannedData: any,
  policy: ResuxHalalPolicy,
  outDir: string,
  options: GenerateHalalReportOptions = {},
): HalalCheckResult {
  const baseReport = applySecondOpinion(evaluateRules(scannedData, policy), options.secondOpinion);

  const createdDate = new Date().toISOString();
  const recordRequirement = options.recordAuthenticationRequirement ?? options.requireAuthenticated === true;
  const reportToSign: Omit<HalalCheckResult, "signature"> = {
    ...baseReport,
    createdDate,
    // Format 2 records the requirement either way. A file at this format with no requirement field was edited
    // after the build, which a start refuses whatever RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT says: stripping the
    // field must not make an artifact that required authentication look like one that never did.
    reportFormat: 2,
    requireAuthenticated: recordRequirement,
  };

  const signature = options.requireAuthenticated === true
    ? generateReportSignature(reportToSign, options.signingSecret)
    : generateReportChecksum(reportToSign);
  const finalReport: HalalCheckResult = {
    ...reportToSign,
    signature,
  };

  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
  }

  const reportPath = path.join(outDir, "halal-report.json");
  writeFileSync(reportPath, JSON.stringify(finalReport, null, 2), "utf8");
  // This build scanned the project, so the artifact is no longer one that was never scanned: a marker left by an
  // earlier compiler-API build in the same output directory would outlive the fact it records.
  clearUnscannedMarker(outDir);

  const mdPath = path.join(outDir, "halal-report.md");
  const mdContent = `
# ResuxJS Halal Core Security Report

- **Generated At**: ${createdDate}
- **Framework Status**: **${finalReport.status.toUpperCase()}**
- **Risk Level**: **${finalReport.riskLevel.toUpperCase()}**
- **Confidence**: ${(finalReport.confidence * 100).toFixed(0)}%
- **Signature**: \`${signature}\`

## Categories Detected
${finalReport.categories.map((category) => `- ${category}`).join("\n") || "No policy categories violated."}

## Reasons
${finalReport.reasons.map((reason) => `- ${reason}`).join("\n") || "No warning elements flagged."}

${finalReport.allowedDataFiles?.length
    ? `## Data Files Allowed By The Project Owner
These files were skipped by the keyword scan because the owner listed them in resux.halal-allow.json. Each entry is bound to the file's SHA-256 hash.
${finalReport.allowedDataFiles.map((file) => `- ${file.path} (sha256 ${file.sha256}): ${file.reason}`).join("\n")}
`
    : ""}${finalReport.allowlistNotes?.length
    ? `## Allowlist Entries Not Applied
${finalReport.allowlistNotes.map((note) => `- ${note.path}: ${note.reason}`).join("\n")}
`
    : ""}${finalReport.translationCatalogs && (finalReport.translationCatalogs.read.length || finalReport.translationCatalogs.notRead.length)
    ? `## Translation Catalogs
${finalReport.translationCatalogs.source === "config"
    ? "These are the catalogs the project's own `i18n.messages` names, which is what the translation sample was built from."
    : "The project's config named no message sources, so the scan fell back to walking `i18n/` and `locales/`. A fallback sample may not match the catalogs the app actually loads, so a reviewer should confirm it against the config."} A catalog that is not read here is still keyword-checked as project text unless its path is listed under Content Scan Scope Exclusions below; this list is what the translation sample has nothing from.
${finalReport.translationCatalogs.read.map((catalog) => `- read: ${catalog}`).join("\n")}
${finalReport.translationCatalogs.notRead.map((catalog) => `- not read: ${catalog.path} (${catalog.reason})`).join("\n")}
`
    : ""}${finalReport.dependencyMetadata && finalReport.dependencyMetadata.read < finalReport.dependencyMetadata.declared
    ? `## Dependency Metadata
${finalReport.dependencyMetadata.declared - finalReport.dependencyMetadata.read} of ${finalReport.dependencyMetadata.declared} declared packages had no manifest this scan could read, so each was judged by its name alone: a description or keyword the rules refuse was not seen. A package is in this count when it is not installed in this tree - an optionalDependency that does not install on this platform, a devDependency pruned from a production install, or a Yarn PnP install, which keeps its packages outside node_modules - or when its installed manifest could not be read, which the build log names. All four manifest fields are counted: dependencies, devDependencies, optionalDependencies and peerDependencies.
`
    : ""}${finalReport.declaredDependencies && finalReport.declaredDependencies.some((dependency) => !dependency.installed)
    ? `## Declared Packages That Do Not Install Here
These packages are declared by the project and are not installed in this tree, so they cannot ship from it. They are still judged by name and by metadata where a manifest could be read; a package listed here that matches a rule is a finding to confirm rather than one to assume away.


${finalReport.declaredDependencies.filter((dependency) => !dependency.installed).map((dependency) => `- ${dependency.name} (${dependency.field}, not installed here)`).join("\n")}
`
    : ""}${finalReport.scanSkips?.length
    ? `## Content Scan Scope Exclusions
These paths or parts of files were not checked by the content scan. A row names the reason; it does not say the excluded content was inspected or cleared.
${finalReport.scanSkips.map((skip) => `- ${skip.path} (${skip.reason})`).join("\n")}
`
    : ""}
## Action Required
${finalReport.recommendedAction}
  `.trim();

  writeFileSync(mdPath, mdContent, "utf8");

  return finalReport;
}
