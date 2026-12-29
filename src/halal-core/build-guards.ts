import { scanDomains } from "./scanner/scanDomains.js";
import { evaluateRules } from "./rules/defaultBlockedRules.js";
import { formatTerminalReport } from "./report/formatTerminalReport.js";
import { isSecondOpinionEnabled, runSecondOpinion } from "./ai/secondOpinion.js";
import { generateHalalReport } from "./report/generateHalalReport.js";
import { loadPolicyOrExit, verifyShippedPolicyOrExit } from "./enforce.js";
import path from "node:path";
import { resuxDocsUrl } from "../docs-links.js";
import { i18nMessageSourcesFromConfig } from "./config.js";
import { verifyCoreIntegrity } from "./tamper/verifyCoreIntegrity.js";
import { describeReportSigningSecretProblem } from "./report/signReport.js";
import { resolveProjectName } from "./review/projectName.js";
import { createReviewEvidenceHash } from "./review/signedReviewFile.js";
import { verifyReviewApproval } from "./review/verifyReviewApproval.js";

// The dev guard and the build guard: both are build-time passes, and both load the source scanner lazily, which imports
// typescript at module scope. They live here so that enforce.ts - which the server runtime imports statically for the
// startup guard - cannot reach the scanner even lazily, and so the artifact's contents stop depending on the build-only
// filter being right about a package the graph still points at.
export async function enforceDevGuard(appRoot: string, outDir: string): Promise<void> {
  if (!verifyCoreIntegrity(appRoot)) {
    console.error("[resux-halal-core] Framework integrity compromised.");
    process.exit(1);
  }

  let mainConfig: Record<string, any> = {};
  const policy = await loadPolicyOrExit(appRoot, "Dev guard", (config) => { mainConfig = config; });
  // The scanner is a build-time dependency, so the dev guard loads it when it runs rather than at import time: the
  // production entry reaches this module for the report checks and must not carry the scan with it.
  const { scanProject } = await import("./scanner/scanProject.js");
  const scanned = scanProject(appRoot, {
    buildDir: path.relative(appRoot, outDir),
    i18nMessages: i18nMessageSourcesFromConfig(mainConfig),
  });
  const report = evaluateRules(scanned, policy);

  const isStrict = policy.halalAI?.strict === true;

  if (report.status === "review_required") {
    const checkReview = verifyReviewApproval(appRoot, report.status, {
      projectName: resolveProjectName(appRoot, policy),
      evidenceHash: createReviewEvidenceHash(report),
    });
    if (!checkReview.approved) {
      console.error(formatTerminalReport(report));
      console.error(`\x1b[31m[resux-halal-core] Cannot start dev server: ${checkReview.reason}\x1b[0m`);
      process.exit(1);
    }
  } else if (report.status === "blocked") {
    console.error(formatTerminalReport(report));
    console.error("\x1b[31m[resux-halal-core] Cannot start dev server: Project violates safety policy.\x1b[0m");
    process.exit(1);
  } else if (report.status === "warning") {
    console.warn(formatTerminalReport(report));
    if (isStrict) {
      console.error("\x1b[31m[resux-halal-core] Dev startup blocked: Strict mode enabled and warnings found.\x1b[0m");
      process.exit(1);
    }
  }
}

export interface HalalBuildGuardOptions {
  /** The deploy target the build resolved to, when the caller knows it. */
  deployTarget?: string;
  /** Why that target was chosen, so a failure can say what made this build a production one. */
  deployReason?: string;
  /**
   * True when the build targets a real deployment (a configured or detected provider) rather than the local default.
   * A report served in production has to be signed with a secret: without one the artifact carries an unkeyed
   * checksum, which anyone who can write to the deployed output can recompute.
   */
  deployTargetIsProduction?: boolean;
}

export async function enforceBuildGuard(
  appRoot: string,
  outDir: string,
  options: HalalBuildGuardOptions = {},
): Promise<void> {
  if (!verifyCoreIntegrity(appRoot)) {
    console.error("[resux-halal-core] Framework integrity compromised.");
    process.exit(1);
  }

  let mainConfig: Record<string, any> = {};
  const policy = await loadPolicyOrExit(appRoot, "Build", (config) => { mainConfig = config; });
  const { scanProject } = await import("./scanner/scanProject.js");
  const scanned = scanProject(appRoot, {
    buildDir: path.relative(appRoot, outDir),
    i18nMessages: i18nMessageSourcesFromConfig(mainConfig),
  });

  const requireAuthenticated = policy.halalAI?.requireAuthenticated === true || process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED === "true";
  let signingSecret: string | undefined = process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  // Checked here rather than inside the signer, which throws and would surface as a stack trace.
  const signingSecretProblem = describeReportSigningSecretProblem(signingSecret);
  if (signingSecretProblem) {
    console.error(
      `\x1b[31m[resux-halal-core] Build failed: the Halal report cannot be signed. ${signingSecretProblem} Set a longer value in your environment or .env file, or unset it to build with an unauthenticated checksum.\x1b[0m`,
    );
    process.exit(1);
  }
  // A configured secret means the deployment expects authenticated reports:
  // the production server guard requires a valid authenticated signature
  // whenever a signing secret is present, so the build must sign with it.
  const requireAuth = requireAuthenticated || Boolean(signingSecret);

  if (!signingSecret) {
    if (requireAuthenticated) {
      console.error(
        `[resux-halal-core] Build failed: RESUX_HALAL_REPORT_SIGNING_SECRET must be configured with at least 32 characters when Halal report authentication is enabled (policy.halalAI.requireAuthenticated = true). Configure it in your .env or environment variables. See ${resuxDocsUrl("/guide/getting-started")} for details.`
      );
      process.exit(1);
    }
    if (options.deployTargetIsProduction) {
      const target = options.deployTarget ? ` (${options.deployTarget})` : "";
      const reason = options.deployReason ? ` Detected by: ${options.deployReason}.` : "";
      console.error(
        `\x1b[31m[resux-halal-core] Build failed: this build targets a deployment${target} and RESUX_HALAL_REPORT_SIGNING_SECRET is not configured, so the Halal report would be written with an unauthenticated checksum.${reason} Anyone who can write to the deployed output can edit that report and recompute the checksum, so a report served in production must be signed with a secret. Set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) in your environment or .env file for the build, and set the same value where the built artifact runs, which refuses a report it has no secret to verify. Or build for the local default target if this is not a production build.\x1b[0m`,
      );
      process.exit(1);
    }
    // No secret, no authentication requirement and no deployment target: the report is written with a plain checksum.
    // A checksum can be verified by any later process, so start and preview still reject a report that
    // was modified after the build. An ephemeral HMAC secret cannot be verified by anything: it is gone
    // when the build ends, and a build signed that way was refused at start, which took a site down.
    // One line, because this is the first thing a new project prints and a block that long reads like a failure.
    // Everything the longer text said is still here in the sentence, the fix and the docs link, and the deployment
    // case above still refuses the build rather than warning.
    console.warn(
      `\x1b[33m[resux-halal-core] Warning: RESUX_HALAL_REPORT_SIGNING_SECRET is not configured, so the Halal report is signed with an unauthenticated checksum that anyone who edits the report can recompute. Copy .env.example to .env and set it (at least 32 characters) for the build and for start to authenticate reports: ${resuxDocsUrl("/guide/getting-started")}\x1b[0m`
    );
  }

  let secondOpinion: Awaited<ReturnType<typeof runSecondOpinion>> = null;
  if (isSecondOpinionEnabled(policy)) {
    try {
      secondOpinion = await runSecondOpinion(evaluateRules(scanned, policy), scanned, policy, { cacheDir: outDir });
    } catch (error) {
      // The AI review is part of this build and it did not complete: fail the build, never pass it.
      const cause = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
      console.error(`\x1b[31m[resux-halal-core] Build failed: the AI review is enabled and could not complete (${cause}).\x1b[0m`);
      process.exit(1);
    }
  }
  let report: ReturnType<typeof generateHalalReport>;
  try {
    report = generateHalalReport(scanned, policy, outDir, {
      requireAuthenticated: requireAuth,
      // The requirement, not the presence of a secret, is what the signed report records: an artifact built with
      // a secret but without the requirement keeps the escape hatch it had.
      recordAuthenticationRequirement: requireAuthenticated,
      signingSecret,
      secondOpinion,
    });
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    console.error(
      `\x1b[31m[resux-halal-core] Build failed: the Halal report could not be signed or written (${cause}). Report signing reads RESUX_HALAL_REPORT_SIGNING_SECRET, which needs at least 32 characters.\x1b[0m`,
    );
    process.exit(1);
  }

  const blockProductionBuild = policy.halalAI?.blockProductionBuild !== false;
  const isStrict = policy.halalAI?.strict === true;

  if (report.status === "review_required") {
    const reviewEvidenceHash = createReviewEvidenceHash(report);
    const reviewProjectName = resolveProjectName(appRoot, policy);
    const checkReview = verifyReviewApproval(appRoot, report.status, {
      projectName: reviewProjectName,
      evidenceHash: reviewEvidenceHash,
    });
    if (!checkReview.approved) {
      console.error(formatTerminalReport(report));
      console.error(`\x1b[31m[resux-halal-core] Build failed: ${checkReview.reason}\x1b[0m`);
      console.error(`[resux-halal-core] A review approval for this build must carry project name "${reviewProjectName ?? ""}" and evidence hash ${reviewEvidenceHash}.`);
      process.exit(1);
    }
  } else if (report.status === "blocked") {
    if (blockProductionBuild) {
      console.error(formatTerminalReport(report));
      console.error("\x1b[31m[resux-halal-core] Build failed: Project violates safety policy.\x1b[0m");
      process.exit(1);
    } else {
      console.warn(formatTerminalReport(report));
      console.warn("\x1b[33m[resux-halal-core] Warning: build-time safety violations found, proceeding due to blockProductionBuild = false.\x1b[0m");
    }
  } else if (report.status === "warning" && isStrict) {
    console.error(formatTerminalReport(report));
    console.error("\x1b[31m[resux-halal-core] Build failed: Strict mode enabled and warnings found.\x1b[0m");
    process.exit(1);
  }
}
