import { scanProject } from "../scanner/scanProject.js";
import { generateHalalReport } from "../report/generateHalalReport.js";
import { describeReportSigningSecretProblem } from "../report/signReport.js";
import { i18nMessageSourcesFromConfig, loadProjectPolicy } from "../config.js";
import path from "node:path";

export async function runHalalReport(appRoot: string, outDir: string): Promise<string> {
  let mainConfig: Record<string, any> = {};
  const policy = await loadProjectPolicy(appRoot, { captureMainConfig: (config) => { mainConfig = config; } });
  const scanned = scanProject(appRoot, {
    buildDir: path.relative(appRoot, outDir),
    i18nMessages: i18nMessageSourcesFromConfig(mainConfig),
  });

  const signingSecret = process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  const secretProblem = describeReportSigningSecretProblem(signingSecret);
  if (secretProblem) {
    throw new Error(`[resux-halal-core] Cannot generate the Halal report: ${secretProblem}`);
  }
  // Read the requirement exactly as the build guard does (enforce.ts), and sign whenever either the requirement or a
  // configured secret calls for it. A configured secret signs the report but does not by itself make authentication a
  // requirement, so the artifact records the requirement from policy/env and nothing wider than that.
  const requireAuthenticated = policy.halalAI?.requireAuthenticated === true
    || process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED === "true";
  const signReport = requireAuthenticated || Boolean(signingSecret);
  if (requireAuthenticated && !signingSecret) {
    throw new Error(
      "[resux-halal-core] Cannot generate the Halal report: report authentication is required "
      + "(policy.halalAI.requireAuthenticated or RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED), but "
      + "RESUX_HALAL_REPORT_SIGNING_SECRET is not set.",
    );
  }

  const report = generateHalalReport(scanned, policy, outDir, {
    requireAuthenticated: signReport,
    recordAuthenticationRequirement: requireAuthenticated,
    signingSecret,
  });

  const reportPath = path.join(outDir, "halal-report.json");
  const signature = report.signature;
  if (!signature) {
    throw new Error("[resux-halal-core] The Halal report was written without a signature.");
  }
  const authenticated = signature.startsWith("hmac-sha256:");
  console.log(`\x1b[32m[resux-halal-core] Generated report at: ${reportPath}\x1b[0m`);
  console.log(`Status: ${report.status}`);
  console.log(`Signature: ${signature} (${authenticated ? "authenticated HMAC" : "unauthenticated checksum"})`);
  if (!authenticated) {
    console.warn(
      "\x1b[33m[resux-halal-core] Warning: this report is not authenticated. Anyone who edits it can recompute the "
      + "checksum, so it does not show that this report is the one this scan wrote. Set "
      + "RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) to sign it.\x1b[0m",
    );
  }

  return reportPath;
}
