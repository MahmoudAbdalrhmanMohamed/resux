import { scanProject } from "./scanner/scanProject.js";
import { scanBuiltOutput, withBuiltOutputReviewPolicy } from "./scanner/scanBuiltOutput.js";
import { evaluateRules } from "./rules/defaultBlockedRules.js";
import { isSecondOpinionEnabled, runSecondOpinion } from "./ai/secondOpinion.js";
import { loadProjectPolicy } from "./config.js";
import { formatTerminalReport } from "./report/formatTerminalReport.js";
import { generateHalalReport } from "./report/generateHalalReport.js";
import { createReviewEvidenceHash } from "./review/signedReviewFile.js";
import { verifyReviewApproval } from "./review/verifyReviewApproval.js";
import { checkOnDiskReportSignature } from "./tamper/verifyReportSignature.js";
import { randomBytes } from "node:crypto";
import { verifyCoreIntegrity } from "./tamper/verifyCoreIntegrity.js";

export async function enforceDevGuard(appRoot: string, outDir: string): Promise<void> {
  if (!verifyCoreIntegrity(appRoot)) {
    console.error("[resux-halal-core] Framework integrity compromised.");
    process.exit(1);
  }

  const policy = await loadProjectPolicy(appRoot);
  const scanned = scanProject(appRoot);
  const report = evaluateRules(scanned, policy);

  const isStrict = policy.halalAI?.strict === true;

  if (report.status === "review_required") {
    const checkReview = verifyReviewApproval(appRoot, report.status, {
      projectName: policy.projectName,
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

export async function enforceBuildGuard(
  appRoot: string,
  outDir: string,
): Promise<void> {
  if (!verifyCoreIntegrity(appRoot)) {
    console.error("[resux-halal-core] Framework integrity compromised.");
    process.exit(1);
  }

  const policy = await loadProjectPolicy(appRoot);
  const scanned = scanProject(appRoot);

  const requireAuthenticated = policy.halalAI?.requireAuthenticated === true || process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED === "true";
  let signingSecret: string | undefined = process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  // A configured secret means the deployment expects authenticated reports:
  // the production server guard requires a valid authenticated signature
  // whenever a signing secret is present, so the build must sign with it.
  let requireAuth = requireAuthenticated || Boolean(signingSecret);

  if (!signingSecret) {
    if (requireAuthenticated) {
      console.error(
        "[resux-halal-core] Build failed: RESUX_HALAL_REPORT_SIGNING_SECRET must be configured with at least 32 characters when Halal report authentication is enabled (policy.halalAI.requireAuthenticated = true). Configure it in your .env or environment variables. See https://resux.dev/getting-started for details."
      );
      process.exit(1);
    } else {
      const ephemeralSecret = randomBytes(32).toString("hex");
      signingSecret = ephemeralSecret;
      process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = ephemeralSecret;
      console.warn(
        "\x1b[33m[resux-halal-core] Warning: RESUX_HALAL_REPORT_SIGNING_SECRET is not configured. Generated an ephemeral signing secret for this build. That secret is gone when the build ends, so resux start and resux preview will reject this build. To run it, set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters, in your environment or .env file; copy .env.example to .env) for the build and for start, then rebuild. For production deployments requiring authenticated Halal reports, always configure it.\x1b[0m"
      );
      requireAuth = true;
    }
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
  const report = generateHalalReport(scanned, policy, outDir, {
    requireAuthenticated: requireAuth,
    signingSecret,
    secondOpinion,
  });

  const blockProductionBuild = policy.halalAI?.blockProductionBuild !== false;
  const isStrict = policy.halalAI?.strict === true;

  if (report.status === "review_required") {
    const checkReview = verifyReviewApproval(appRoot, report.status, {
      projectName: policy.projectName,
      evidenceHash: createReviewEvidenceHash(report),
    });
    if (!checkReview.approved) {
      console.error(formatTerminalReport(report));
      console.error(`\x1b[31m[resux-halal-core] Build failed: ${checkReview.reason}\x1b[0m`);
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

/**
 * Final build pass over `.output`: the source scan skips node_modules, so this is
 * what sees bundled dependency code. Hits are review-required, never an automatic
 * block (libraries can contain dictionary words), and the signed review file
 * covers them. Off with `halalAI.scanBuiltOutput: false`.
 */
export async function enforceBuiltOutputGuard(appRoot: string): Promise<void> {
  const policy = await loadProjectPolicy(appRoot);
  if (policy.halalAI?.scanBuiltOutput === false) {
    return;
  }

  const outputTexts = scanBuiltOutput(appRoot);
  if (outputTexts.length === 0) {
    return;
  }

  const scanned = {
    routes: [],
    pages: [],
    components: [],
    apiRoutes: [],
    metadata: {},
    envNames: [],
    dependencies: {},
    i18nWords: [],
    contentTexts: outputTexts,
    endpoints: [],
    allowedData: { applied: [], rejected: [] },
  };
  const report = evaluateRules(scanned, withBuiltOutputReviewPolicy(policy));
  if (report.status === "allowed") {
    return;
  }

  if (report.status === "warning") {
    console.warn(formatTerminalReport(report));
    if (policy.halalAI?.strict === true) {
      console.error("\x1b[31m[resux-halal-core] Build failed: Strict mode enabled and built-output warnings found.\x1b[0m");
      process.exit(1);
    }
    return;
  }

  const checkReview = verifyReviewApproval(appRoot, report.status, {
    projectName: policy.projectName,
    evidenceHash: createReviewEvidenceHash(report),
  });
  if (!checkReview.approved) {
    console.error(formatTerminalReport(report));
    console.error(`\x1b[31m[resux-halal-core] Build failed: the built output needs review (${checkReview.reason}). The hit is in .output, which bundles dependency code; approve it with a signed review-approval.json, or turn this pass off with halalAI.scanBuiltOutput: false.\x1b[0m`);
    process.exit(1);
  }
}

export function enforcePreviewGuard(outDir: string): void {
  const check = checkOnDiskReportSignature(outDir);
  if (!check.valid) {
    console.error(`\x1b[31m[resux-halal-core] Preview rejected: ${check.reason}\x1b[0m`);
    if (!process.env.RESUX_HALAL_REPORT_SIGNING_SECRET && /integrity check is invalid/.test(check.reason ?? "")) {
      console.error(
        "\x1b[33m[resux-halal-core] RESUX_HALAL_REPORT_SIGNING_SECRET is not set. A build without it signs the report with a temporary secret that is gone afterwards. Set the same secret (at least 32 characters, in your environment or .env file) for the build and for start, then rebuild. To run the build without it, use: node .output/server/index.mjs\x1b[0m",
      );
    }
    process.exit(1);
  }
}

export function enforceProductionServerGuard(outDir: string): void {
  const requireAuthenticated = process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED === "true" || Boolean(process.env.RESUX_HALAL_REPORT_SIGNING_SECRET);
  const check = checkOnDiskReportSignature(outDir, {
    requireAuthenticated,
    secret: process.env.RESUX_HALAL_REPORT_SIGNING_SECRET,
  });
  if (!check.valid) {
    if (!requireAuthenticated) {
      console.warn("\x1b[33m[resux-halal-core] Warning: Starting server without authenticated Halal report signature.\x1b[0m");
      return;
    }
    console.error(`\x1b[31m[resux-halal-core] Production server startup rejected: ${check.reason}\x1b[0m`);
    process.exit(1);
  }
}

export function enforceDeploymentGuard(outDir: string): void {
  const check = checkOnDiskReportSignature(outDir, { requireAuthenticated: true });
  if (!check.valid) {
    console.error(`\x1b[31m[resux-halal-core] Deployment rejected: ${check.reason}\x1b[0m`);
    process.exit(1);
  }
}
