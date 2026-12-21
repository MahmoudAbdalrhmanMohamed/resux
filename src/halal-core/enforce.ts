import { resuxDocsUrl } from "../docs-links.js";
import { scanDomains } from "./scanner/scanDomains.js";
import { evaluateRules } from "./rules/defaultBlockedRules.js";
import { scanNamedVariants } from "./rules/scanVariants.js";
import { isSecondOpinionEnabled, runSecondOpinion } from "./ai/secondOpinion.js";
import { i18nMessageSourcesFromConfig, loadProjectPolicy, readShippedConfigFile, SHIPPED_CONFIG_RELATIVE, type ResuxHalalPolicy } from "./config.js";
import { formatTerminalReport } from "./report/formatTerminalReport.js";
import { generateHalalReport } from "./report/generateHalalReport.js";
import { describeReportSigningSecretProblem } from "./report/signReport.js";
import { resolveProjectName } from "./review/projectName.js";
import { createReviewEvidenceHash } from "./review/signedReviewFile.js";
import { verifyReviewApproval } from "./review/verifyReviewApproval.js";
import { checkOnDiskReportSignature } from "./tamper/verifyReportSignature.js";
import { isAuthenticatedIntegritySignature } from "./crypto/integrity.js";
import { normalizeReportStatus } from "./report/verifyReport.js";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { verifyCoreIntegrity } from "./tamper/verifyCoreIntegrity.js";
import { readUnscannedMarker, UNSCANNED_MARKER_FILE, type UnscannedMarker } from "./report/unscannedMarker.js";

/**
 * Loads the project's policy for a gate. A config that exists and cannot be loaded throws out of
 * loadProjectPolicy, and the gate refuses here: running on the defaults would drop every category the project
 * hardened, which is the hole this closes. A project with no config file at all still gets the defaults.
 */
async function loadPolicyOrExit(
  appRoot: string,
  gate: string,
  captureMainConfig?: (config: Record<string, any>) => void,
): Promise<ResuxHalalPolicy> {
  try {
    return await loadProjectPolicy(appRoot, captureMainConfig ? { captureMainConfig } : {});
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    console.error(
      `\x1b[31m[resux-halal-core] ${gate} failed: the Halal configuration could not be loaded, so this project's policy is unknown. Running on the defaults would drop every category it hardened. ${cause}\x1b[0m`,
    );
    process.exit(1);
  }
}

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
        `\x1b[31m[resux-halal-core] Build failed: this build targets a deployment${target} and RESUX_HALAL_REPORT_SIGNING_SECRET is not configured, so the Halal report would be written with an unauthenticated checksum.${reason} Anyone who can write to the deployed output can edit that report and recompute the checksum, so a report served in production must be signed with a secret. Set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) in your environment or .env file for the build, or build for the local default target if this is not a production build.\x1b[0m`,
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

/**
 * A deployment resolves its halal policy from the compiled config the build ships, because it has no source config.
 * When this project's policy is not in that shipped copy, the deployed site would scan on defaults or refuse
 * everything, so the build stops here and names the file it looked in.
 */
function verifyShippedPolicyOrExit(appRoot: string, outDir: string | undefined, policy: ResuxHalalPolicy): void {
  const hasPolicy = policy.halalAI !== undefined || policy.projectType !== undefined;
  if (!hasPolicy) {
    return;
  }
  const nitroServerDir = path.join(appRoot, ".output", "server");
  // What a deployment actually reads. When the build emitted a Nitro output, that output is what runs, so its own copy
  // is the one that must carry the policy: a compile copy that matches proves nothing about a deployment whose bundle
  // left the config out (a `minify: true` nitro build drops the raw chunk entirely). A build that emits only a compile
  // directory is still checked against the copy it would deploy.
  // The same order the deployment itself reads: the build's compiled config first, because that is the copy with the
  // policy folded in, then Nitro's raw chunk for a build that has nothing else. Checking only the raw chunk refused a
  // build whose policy was in the copy beside it, and a `minify: true` Nitro build drops the raw chunk - which the build
  // now answers by writing the compiled config where the deployment reads it.
  const candidates = existsSync(nitroServerDir)
    ? [path.join(nitroServerDir, "config.mjs"), path.join(nitroServerDir, SHIPPED_CONFIG_RELATIVE)]
    : outDir
      ? [path.join(outDir, "server", "config.mjs")]
      : [];
  if (candidates.length === 0) {
    return;
  }
  const deployedCopy = candidates.find((file) => readShippedConfigFile(file) !== null) ?? candidates[0];
  const shipped = readShippedConfigFile(deployedCopy);
  const same =
    shipped !== null
    && JSON.stringify(shipped.halalAI ?? null) === JSON.stringify(policy.halalAI ?? null)
    && JSON.stringify(shipped.projectType ?? null) === JSON.stringify(policy.projectType ?? null);
  if (same) {
    return;
  }
  // Name the real cause: the file that was looked in, and the sources that declare the policy it lacks.
  const declaredIn = halalPolicySourceFiles(appRoot);
  const where = declaredIn.length > 0 ? declaredIn.join(" and ") : "the project config";
  const why = shipped === null
    ? `${deployedCopy} is missing or cannot be read`
    : `${deployedCopy} does not carry the policy`;
  console.error(
    `\x1b[31m[resux-halal-core] Built-output guard failed: ${why}, and ${where} declares a policy the deployment must carry. A deployment has no resux.config or resux.halal.config, so it would refuse every request instead of enforcing this project's policy. Rebuild, and check that halalAI and projectType are plain data in ${where}.\x1b[0m`,
  );
  process.exit(1);
}

/** The source files that actually declare this project's halal policy, for the guard's message. */
function halalPolicySourceFiles(appRoot: string): string[] {
  return [
    "resux.config.ts",
    "resux.config.js",
    "resux.config.mjs",
    "resux.halal.config.ts",
    "resux.halal.config.js",
    "resux.halal.config.mjs",
  ]
    .map((name) => path.join(appRoot, name))
    .filter((file) => {
      if (!existsSync(file)) {
        return false;
      }
      try {
        return /\bhalalAI\b|\bprojectType\b/.test(readFileSync(file, "utf8"));
      } catch {
        return true;
      }
    });
}

/**
 * Final build pass over `.output`: the source scan skips node_modules, so this is
 * what sees bundled dependency code. Hits are review-required, never an automatic
 * block (libraries can contain dictionary words), and the signed review file
 * covers them. Off with `halalAI.scanBuiltOutput: false`.
 * @internal
 */
export async function enforceBuiltOutputGuard(appRoot: string, outDir?: string, deployTarget?: string): Promise<void> {
  const policy = await loadPolicyOrExit(appRoot, "Built-output guard");
  verifyShippedPolicyOrExit(appRoot, outDir, policy);
  if (policy.halalAI?.scanBuiltOutput === false) {
    return;
  }

  // The scan is the quietest stretch of a build: several seconds with nothing printed, right after Nitro says the
  // output is ready. One line before the work starts, so a reader sees a build that is still going rather than a
  // build that has stopped.
  console.log("[resux-halal-core] Scanning the built output for keyword matches.");

  const { formatIdentifierWalk, scanBuiltOutputParts } = await import("./scanner/scanBuiltOutput.js");
  const { appTexts: outputTexts, dependencyTexts, analyzerFindings, scanSkips, identifierWalk } = scanBuiltOutputParts(appRoot, outDir, undefined, deployTarget);
  // The record behind the identifier blanking, printed with the build: which directories were not read and why, so a
  // reader sees what the record leaves out instead of trusting that leaving it out did not matter.
  if (identifierWalk.ran) {
    console.log(formatIdentifierWalk(identifierWalk));
  }
  if (scanSkips.length) {
    const counts = new Map<string, number>();
    for (const { reason } of scanSkips) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    const summary = [...counts].map(([reason, count]) => `${reason}: ${count}`).join("; ");
    console.log(`[resux-halal-core] Built-output scope excludes these paths or spans from keyword checking (${summary}).`);
  }
  if (outputTexts.length === 0 && dependencyTexts.length === 0 && analyzerFindings.length === 0) {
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
    // Dependency-only chunks skip the keyword rules but not the domain check.
    endpoints: scanDomains(dependencyTexts),
    // A file the analyzers could read but not analyze is never clean: it becomes a review finding naming the file.
    dynamicFindings: analyzerFindings,
    scanSkips,
    allowedData: { applied: [], rejected: [] },
  };
  const { withBuiltOutputReviewPolicy } = await import("./scanner/scanBuiltOutput.js");
  const report = evaluateRules(scanned, withBuiltOutputReviewPolicy(policy));
  if (report.status === "allowed") {
    return;
  }

  if (report.status === "warning") {
    console.warn(formatTerminalReport(report));
    printBuiltOutputHitLocations(appRoot, report, console.warn);
    if (policy.halalAI?.strict === true) {
      console.error("\x1b[31m[resux-halal-core] Build failed: Strict mode enabled and built-output warnings found.\x1b[0m");
      process.exit(1);
    }
    return;
  }

  // The built-output report is never written to disk, so this hash exists nowhere else: without printing it
  // nobody can produce an approval that matches, and the escape hatch the message offers cannot be used.
  const reviewEvidenceHash = createReviewEvidenceHash(report);
  const reviewProjectName = resolveProjectName(appRoot, policy);
  const checkReview = verifyReviewApproval(appRoot, report.status, {
    projectName: reviewProjectName,
    evidenceHash: reviewEvidenceHash,
  });
  // Nothing the scanner can see is excused: a hit that came from a name the build generated is a review finding like
  // any other. A minifier's name and a name composed to slip a term past the scanner are the same artifact, and intent
  // is the only thing that separates them, so the file goes to a human with the offset and the variant named.
  const captured: string[] = [];
  const located = printBuiltOutputHitLocations(appRoot, report, (message) => captured.push(message));
  if (!checkReview.approved) {
    console.error(formatTerminalReport(report));
    console.error(captured.join("\n"));
    console.error(`[resux-halal-core] A review approval for this build must carry project name "${reviewProjectName ?? ""}" and evidence hash ${reviewEvidenceHash}.`);
    console.error(`\x1b[31m[resux-halal-core] Build failed: the built output needs review (${checkReview.reason}). ${describeBuiltOutputReviewRemedy(located)}\x1b[0m`);
    process.exit(1);
  }
}

/** How many files and how many hits per file the report prints. Every hit is counted; the printing is bounded. */
const MAX_PRINTED_FILES = 10;
const MAX_PRINTED_HITS_PER_FILE = 10;
/** Characters a window may show on each side of a hit. */
const NORMALIZED_HIT_WINDOW = 24;

export interface BuiltOutputHitLocations {
  /** How many hit occurrences were found and judged. */
  located: number;
  /** Kept for callers that still read it: nothing is excused any more, so this is always false once a hit exists. */
  generatedOnly: boolean;
  /** Hits a transform produced with no offset in the file, or a file that could not be read. */
  unlocated: number;
}

/** Keeps a window taken from a bundle on one line: control characters become spaces, runs collapse. */
function printableWindow(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
}

/** The raw text around an offset, with the matched letters masked. */
function maskedRawWindow(raw: string, offset: number, length: number): string {
  const start = Math.max(0, offset - NORMALIZED_HIT_WINDOW);
  const end = Math.min(raw.length, offset + length + NORMALIZED_HIT_WINDOW);
  const before = printableWindow(raw.slice(start, offset));
  const after = printableWindow(raw.slice(offset + length, end));
  return `${start > 0 ? "…" : ""}${before}${"*".repeat(length)}${after}${end < raw.length ? "…" : ""}`;
}

/**
 * Prints where in `.output` each hit sits: the file, the offset in the file, and a masked window around it. The matched
 * letters are never printed, so a report can be pasted into a ticket without repeating them.
 *
 * Three things this owes the reader. An offset it can give, it gives: for a transform that keeps the text length, the
 * offset in the variant is the offset in the file, and saying "no offset" while printing the number sends a reader
 * looking for something else. A window it prints, it prints from the file: the lowercased leetspeak variant of a bundle
 * says definenitroplugin where the file says defineNitroPlugin, and a reader who searches for the first finds nothing.
 * And every hit is counted even when the printing is capped, because a cap that reports nothing is how "I stopped
 * looking" becomes "clean".
 * @internal
 */
export function printBuiltOutputHitLocations(
  appRoot: string,
  report: { matchedFiles: string[]; matchedSnippets: string[] },
  log: (message: string) => void,
): BuiltOutputHitLocations {
  const result: BuiltOutputHitLocations = { located: 0, generatedOnly: false, unlocated: 0 };
  const files = report.matchedFiles.filter((file) => file.startsWith(".output/"));
  if (files.length === 0) {
    return result;
  }
  const needles = Array.from(new Set(report.matchedSnippets.map((snippet) => snippet.toLowerCase()).filter((snippet) => snippet.length > 0)));
  const lines = ["[resux-halal-core] Where the built-output hits are (file, offset in the file, and a masked window; the matched letters are not printed):"];
  let printedFiles = 0;
  for (const file of files) {
    let rawOriginal: string;
    try {
      rawOriginal = readFileSync(path.join(appRoot, file), "utf8");
    } catch {
      // A file this pass cannot read is a hit it cannot judge, so it is a finding rather than a pass.
      result.unlocated += 1;
      if (printedFiles < MAX_PRINTED_FILES) {
        lines.push(`- ${file}: could not be read again`);
        printedFiles += 1;
      }
      continue;
    }
    const raw = rawOriginal.toLowerCase();
    const hits: string[] = [];
    for (const needle of needles) {
      // Every occurrence of every needle decides the verdict, and each is printed once however many transforms produce
      // it: leetspeak and leetspeak-raw both match the same letters at the same offset.
      const seen = new Set<number>();
      for (let at = raw.indexOf(needle); at !== -1; at = raw.indexOf(needle, at + needle.length)) {
        seen.add(at);
        result.located += 1;
        hits.push(`offset ${at} in the file, in written text: "${maskedRawWindow(rawOriginal, at, needle.length)}"`);
      }
      for (const variant of scanNamedVariants(rawOriginal)) {
        if (variant.kind === "raw") continue;
        const haystack = variant.text.toLowerCase();
        const lengthPreserving = variant.text.length === rawOriginal.length;
        for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
          // The raw pass already judged this occurrence; a transform that only changed its case is not a second hit.
          if (lengthPreserving && raw.startsWith(needle, at)) continue;
          if (lengthPreserving) {
            if (seen.has(at)) continue;
            seen.add(at);
            result.located += 1;
            hits.push(`offset ${at} in the file, from the "${variant.kind}" variant: "${maskedRawWindow(rawOriginal, at, needle.length)}"`);
            continue;
          }
          result.located += 1;
          result.unlocated += 1;
          const start = Math.max(0, at - NORMALIZED_HIT_WINDOW);
          const end = Math.min(variant.text.length, at + needle.length + NORMALIZED_HIT_WINDOW);
          const window = `${start > 0 ? "…" : ""}${printableWindow(variant.text.slice(start, at))}${"*".repeat(needle.length)}${printableWindow(variant.text.slice(at + needle.length, end))}${end < variant.text.length ? "…" : ""}`;
          hits.push(`no offset in the file; the hit came from the "${variant.kind}" variant, which changes the text length, at its offset ${at}: "${window}"`);
        }
      }
    }
    if (hits.length === 0) {
      result.unlocated += 1;
      if (printedFiles < MAX_PRINTED_FILES) {
        lines.push(`- ${file}: no offset in the file (the hit came from a normalized form of the text)`);
        printedFiles += 1;
      }
      continue;
    }
    if (printedFiles < MAX_PRINTED_FILES) {
      const shown = hits.slice(0, MAX_PRINTED_HITS_PER_FILE);
      const rest = hits.length - shown.length;
      lines.push(`- ${file}: ${shown.join("; ")}${rest > 0 ? ` (+${rest} more in this file, counted but not printed)` : ""}, of ${raw.length} characters`);
      printedFiles += 1;
    }
  }
  if (files.length > printedFiles) {
    lines.push(`- (${files.length - printedFiles} more matched files, counted but not printed)`);
  }
  log(lines.join("\n"));
  return result;
}

/**
 * What a developer can do about built-output hits, worded for what the hits actually are. Hits inside a
 * generated name are the scan matching a hash by chance, and saying "dependency code" would send them to
 * the wrong place: the name changes when the chunk's code changes, and nothing else about the project is wrong.
 */
function describeBuiltOutputReviewRemedy(_located: BuiltOutputHitLocations): string {
  return "The hits are in .output, which bundles code the project did not write, and a hit inside a name the build generated counts like any other: approve them with a signed review-approval.json, or turn this pass off with halalAI.scanBuiltOutput: false.";
}

/**
 * Why a report was refused, in terms of what to do about it. "Integrity check is invalid or the report has
 * been modified" describes three different problems as one: a report whose checksum is checked and does not
 * match (someone edited it), a report signed with a secret this process does not have (nothing here can check
 * it either way), and a report that is fine but unauthenticated while this process requires authentication.
 * Only the first is a security event, and only the first is fixed by looking at the artifact. This says which
 * one it is and names the variable, and it keys on what the file carries, not on the words in the reason.
 */
interface ReportRejectionState {
  hasSecret: boolean;
  authenticatedSignature: boolean;
  requireAuthenticated: boolean;
  /** The report itself records that its build required an authenticated report. */
  requirementRecorded: boolean;
  reportPresent: boolean;
  neverScannedMarker: boolean;
  /**
   * The command whose own rule requires the authenticated report, when the requirement is not the environment's. A
   * deploy always requires one; saying "because RESUX_HALAL_REPORT_SIGNING_SECRET or
   * RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED is set" sent a person looking for a variable nobody had set.
   */
  requiredBy?: "deploy";
}

function describeReportRejection(
  reason: string | undefined,
  state: ReportRejectionState,
): string {
  const detail = reason ?? "the Halal report could not be verified.";

  if (!state.reportPresent) {
    const why = state.neverScannedMarker
      ? `This artifact carries ${UNSCANNED_MARKER_FILE}, which records that its build never ran the Halal report pass, but this process authenticates reports, so an artifact that was never scanned cannot be served here.`
      : `A build made by \`resux build\` writes halal-report.json, and a build made through the compiler API writes ${UNSCANNED_MARKER_FILE} instead. This artifact has neither, so the report was removed after the build or the build did not finish.`;
    const remedy = state.requireAuthenticated
      ? "Run `resux build` with RESUX_HALAL_REPORT_SIGNING_SECRET set (at least 32 characters) and serve the artifact that build wrote."
      : "Run `resux build` and serve the artifact that build wrote.";
    return `${detail} ${why} ${remedy}`;
  }

  if (state.requireAuthenticated && !state.authenticatedSignature) {
    const why = state.requirementRecorded
      ? "because the report itself records that its build required an authenticated report (policy.halalAI.requireAuthenticated or RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED at build time)"
      : state.requiredBy === "deploy"
        ? "because `resux deploy` requires an authenticated report"
        : "because RESUX_HALAL_REPORT_SIGNING_SECRET or RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED is set";
    const remedy = state.requiredBy === "deploy"
      ? "Rebuild with RESUX_HALAL_REPORT_SIGNING_SECRET set for the build, then run `resux deploy` with the same value in the environment."
      : "Rebuild with RESUX_HALAL_REPORT_SIGNING_SECRET set for the build, then set the same value for start.";
    return `${detail} The report is not authenticated: it carries a plain sha256 checksum, and this process requires an authenticated HMAC signature ${why}. ${remedy}`;
  }

  if (state.authenticatedSignature && !state.hasSecret) {
    if (state.requireAuthenticated) {
      const why = state.requirementRecorded
        ? "while the report records that its build required an authenticated report"
        : state.requiredBy === "deploy"
          ? "while `resux deploy` requires an authenticated report"
          : "while this process requires an authenticated report";
      const remedy = state.requiredBy === "deploy"
        ? "Set the same secret the build used in the environment that runs `resux deploy`."
        : "Set the same secret the build used for start.";
      return `${detail} The report is signed with an HMAC, and only RESUX_HALAL_REPORT_SIGNING_SECRET can check it, ${why}, and this process does not have that secret. ${remedy}`;
    }
    return `${detail} The report is signed with an HMAC, which only RESUX_HALAL_REPORT_SIGNING_SECRET can check, and this process does not have it. Set the same secret the build used for start, or set ${UNVERIFIABLE_REPORT_FLAG}=true to serve this artifact anyway, knowing that nothing in this process can check it.`;
  }

  if (state.authenticatedSignature) {
    return `${detail} Either the report was signed with a different RESUX_HALAL_REPORT_SIGNING_SECRET than the one this process has, or the report file was modified after the build. Rebuild with the same secret, or restore the report the build wrote.`;
  }

  if (/integrity check is invalid/i.test(detail)) {
    return `${detail} The report does not match the checksum the build wrote, so it was modified after the build. Rebuild and serve the report that build wrote, and set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) for the build and for start so the report is authenticated as well.`;
  }

  return detail;
}

/**
 * The escape hatch for a legacy artifact whose report carries an HMAC this process has no secret for. Serving
 * something nothing here can check is a decision a person makes on purpose, so the flag reads like one and only
 * the word true turns it on: a 1, a yes or a typo keeps the guard closed.
 */
const UNVERIFIABLE_REPORT_FLAG = "RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT";

function allowUnverifiableReportFromEnv(): boolean {
  return (process.env[UNVERIFIABLE_REPORT_FLAG] ?? "").trim().toLowerCase() === "true";
}

function readOnDiskReport(outDir: string): Record<string, unknown> | undefined {
  try {
    const content = JSON.parse(readFileSync(path.join(outDir, "halal-report.json"), "utf8"));
    return content && typeof content === "object" && !Array.isArray(content)
      ? (content as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function onDiskReportIsPresent(outDir: string): boolean {
  return existsSync(path.join(outDir, "halal-report.json"));
}

// Which signature the report on disk carries. A checksum can be verified by any process; an HMAC can only be
// verified by one that holds the secret, so "cannot verify" has two very different causes and fixes.
function onDiskReportSignatureIsAuthenticated(outDir: string): boolean {
  return isAuthenticatedIntegritySignature(readOnDiskReport(outDir)?.signature);
}

/**
 * RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED is read the same way everywhere, and it fails closed: only an
 * explicit false, 0 or empty value turns authentication off. "1", "TRUE", "yes" and a typo all keep it on,
 * because the difference between refuse and serve must not depend on how someone spelled yes.
 */
function requireAuthenticatedFromEnv(): boolean {
  const raw = (process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED ?? "").trim().toLowerCase();
  return !(raw === "" || raw === "false" || raw === "0");
}

function warnUnauthenticatedReport(prefix: string): void {
  console.warn(
    `\x1b[33m[resux-halal-core] Warning: ${prefix} a Halal report signed with an unauthenticated checksum. That checksum catches a report edited without recomputing it, but anyone who edits the report can recompute the checksum, so it does not show that this report is the one your build wrote. Set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) for the build and for start to authenticate it.\x1b[0m`,
  );
}

function warnNeverScanned(marker: UnscannedMarker): void {
  console.warn(
    `\x1b[33m[resux-halal-core] Warning: serving a build that was never scanned. This artifact carries ${UNSCANNED_MARKER_FILE} (written by ${marker.writtenBy} on ${marker.createdDate}) and no Halal report, so no policy check was made for it. Build with \`resux build\` to produce a scanned artifact, and set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) for the build and for start to authenticate its report.\x1b[0m`,
  );
}

function warnUnverifiableByChoice(reason: string): void {
  console.warn(
    `\x1b[33m[resux-halal-core] Warning: serving a Halal report that cannot be verified (${reason}) because ${UNVERIFIABLE_REPORT_FLAG}=true is set and RESUX_HALAL_REPORT_SIGNING_SECRET is not available. Nothing in this process can check this artifact, and that includes the verdict it records: a report whose status was edited from blocked to allowed also serves under this flag. Set the same signing secret the build used, and unset ${UNVERIFIABLE_REPORT_FLAG}, to verify it.\x1b[0m`,
  );
}

/**
 * The refusals that need no signature, in the order they run: a verdict this framework cannot read, a blocked
 * verdict, a report format it does not write, and a current-format report with no recorded requirement. Each one
 * prints the reason and exits; the caller keeps the signature check and the two warnings that may still serve.
 */
function refuseUnservableReport(
  report: Record<string, unknown> | undefined,
  rejection: string,
  state: {
    verdict: ReturnType<typeof normalizeReportStatus>;
    rawReportFormat: unknown;
    reportFormat: number | undefined;
    reportFormatInvalid: boolean;
    requirementMissing: boolean;
  },
): void {
  if (report && !state.verdict) {
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report carries a status this framework does not write (${Array.isArray(report.status) ? "an array" : JSON.stringify(report.status)}), so its verdict cannot be read. A report this framework writes carries allowed, warning, review_required or blocked. Rebuild and serve the report that build wrote.\x1b[0m`,
    );
    process.exit(1);
  }
  if (state.verdict === "blocked") {
    const reasons = Array.isArray(report?.reasons) ? (report?.reasons as unknown[]).map(String).join(", ") : "";
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report records a blocked build${reasons ? ` (${reasons})` : ""}. A blocked build cannot be served: remove what the policy blocks and rebuild, or restore the artifact the last allowed build wrote.\x1b[0m`,
    );
    process.exit(1);
  }
  if (state.reportFormatInvalid) {
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report declares a format this framework does not write (${JSON.stringify(state.rawReportFormat)}). Rebuild and serve the report that build wrote.\x1b[0m`,
    );
    process.exit(1);
  }
  if (state.requirementMissing) {
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report declares format ${state.reportFormat} and carries no authentication requirement, and a report this framework writes at that format always records one. This file was edited after the build. Rebuild and serve the report that build wrote.\x1b[0m`,
    );
    process.exit(1);
  }
}

// The CLI start path and the programmatic handler have to agree: the same artifact, the same secret, the same
// answer. They did not, and a build made without the signing secret was refused by `resux start` at cold start
// while the handler served it with a warning.
//
// The only thing that may make this guard tolerant is a named configuration decision by the operator, never a
// property of the artifact under inspection. So: a blocked verdict and an expired verdict are fatal always; a
// report that does not match its checksum is fatal always, because that is tamper evidence; a missing report is
// fatal unless the artifact records that its build never scanned, and only while reports are not being
// authenticated; an HMAC report this process has no secret for is fatal unless the operator set
// RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT=true by name.
function guardReportAtStart(outDir: string, rejection: string, options: { localOnly?: boolean } = {}): void {
  const secret = process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  const report = readOnDiskReport(outDir);
  // A build that required an authenticated report records that requirement inside the signed payload, so the
  // artifact carries it and a start enforces it. That is the difference between the operator's escape hatch and a
  // requirement the project set: RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT excuses an artifact that never recorded a
  // requirement, and cannot excuse one that did. A report written before the field existed records nothing.
  const rawReportFormat = report?.reportFormat;
  // This framework writes one format. Anything else that declares a format at all is refused rather than read as
  // format 1: a quoted "2" or a declared 1 would otherwise step around the check below by looking like a report that
  // never carried a format. A report with no format field at all is a genuine older artifact and keeps its behaviour.
  const reportFormatInvalid = rawReportFormat !== undefined && rawReportFormat !== 2;
  const reportFormat = typeof rawReportFormat === "number" ? rawReportFormat : undefined;
  const declaresCurrentFormat = reportFormat !== undefined && reportFormat >= 2;
  const requirementRecorded = report?.requireAuthenticated === true;
  // A file at the current format always records the requirement, true or false. A missing field there is not an
  // older artifact, it is an edited one, and it is refused before any signature question so the escape hatch
  // cannot excuse it.
  const requirementMissing = declaresCurrentFormat && typeof report?.requireAuthenticated !== "boolean";
  const requireAuthenticated = requirementRecorded || requirementMissing || requireAuthenticatedFromEnv() || Boolean(secret);

  // A blocked verdict is fatal whatever else is true about the file. It is read from the report itself, before
  // any signature question, so an artifact nothing here can verify is still refused for the verdict it records.
  // The verdict is normalised, and a verdict this framework does not write is refused rather than read as
  // allowed: an editor can spell it "Blocked" or " blocked " and recompute the checksum.
  const verdict = normalizeReportStatus(report?.status);
  // The four states that refuse an artifact outright, in the order a report that fails more than one of them is
  // refused for: an unreadable verdict, a blocked verdict, a format this framework does not write, and a report at
  // the current format that lost its recorded requirement. None of them looks at a signature, so an artifact nothing
  // in this process can verify is still refused for what it says about itself.
  refuseUnservableReport(report, rejection, { verdict, rawReportFormat, reportFormat, reportFormatInvalid, requirementMissing });

  const check = checkOnDiskReportSignature(outDir, { requireAuthenticated, secret });
  if (check.valid) {
    // A server bound to a loopback address only serves this machine, and the build that wrote this artifact has
    // already said the same thing: the line is a repeat, not a warning anyone can act on. Every other bind - the
    // default one included, which listens on every interface - keeps it, because then the artifact really is being
    // served to somebody else.
    if (!requireAuthenticated && options.localOnly !== true) {
      warnUnauthenticatedReport("Serving");
    }
    return;
  }

  const reason = check.reason ?? "";
  const reportPresent = onDiskReportIsPresent(outDir);
  const authenticatedSignature = reportPresent && onDiskReportSignatureIsAuthenticated(outDir);
  // A report's markdown sibling is written by the same build, so an artifact that kept one and lost the other
  // lost its report after the build, and no marker excuses that.
  const marker = reportPresent || existsSync(path.join(outDir, "halal-report.md"))
    ? undefined
    : readUnscannedMarker(outDir);

  if (!reportPresent) {
    // A missing report is not the same state as an unverifiable one, and it is never tolerated silently. What
    // makes it servable is the artifact recording that it was built without the report pass, and only while
    // this process has not been asked to authenticate reports: a process that does refuses an unscanned
    // artifact outright, so deleting the report of a blocked build and forging that record does not help it.
    if (marker && !requireAuthenticated) {
      warnNeverScanned(marker);
      return;
    }
  } else if (!secret && authenticatedSignature && !requireAuthenticated && allowUnverifiableReportFromEnv()) {
    // The report is here and its HMAC cannot be checked by anything in this process: that is not evidence of
    // tampering, and serving it is the operator's call, made by name.
    warnUnverifiableByChoice(reason);
    return;
  }

  console.error(
    `\x1b[31m[resux-halal-core] ${rejection}: ${describeReportRejection(reason, { hasSecret: Boolean(secret), authenticatedSignature, requireAuthenticated, requirementRecorded, reportPresent, neverScannedMarker: Boolean(marker) })}\x1b[0m`,
  );
  process.exit(1);
}

export function enforcePreviewGuard(outDir: string, options: { localOnly?: boolean } = {}): void {
  guardReportAtStart(outDir, "Preview rejected", options);
}

export function enforceProductionServerGuard(outDir: string): void {
  guardReportAtStart(outDir, "Production server startup rejected");
}

/**
 * The last thing a build does: the artifact it just wrote has to be one a start or preview will accept.
 * Failing here leaves the previous deployment serving; failing at cold start takes every route down with a
 * platform error nobody can read.
 * @internal
 */
export function enforceBuildReportGuard(outDir: string): void {
  const secret = process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  const requirementRecorded = readOnDiskReport(outDir)?.requireAuthenticated === true;
  const requireAuthenticated = requirementRecorded || requireAuthenticatedFromEnv() || Boolean(secret);
  const check = checkOnDiskReportSignature(outDir, { requireAuthenticated, secret });
  if (!check.valid) {
    console.error(
      `\x1b[31m[resux-halal-core] Build failed: the Halal report this build wrote cannot be verified (${describeReportRejection(check.reason, { hasSecret: Boolean(secret), authenticatedSignature: onDiskReportSignatureIsAuthenticated(outDir), requireAuthenticated, requirementRecorded, reportPresent: onDiskReportIsPresent(outDir), neverScannedMarker: false })}). A start or preview would reject this artifact, so the build fails here instead of at process start.\x1b[0m`,
    );
    process.exit(1);
  }
}

export function enforceDeploymentGuard(outDir: string): void {
  const check = checkOnDiskReportSignature(outDir, { requireAuthenticated: true });
  if (!check.valid) {
    console.error(
      `\x1b[31m[resux-halal-core] Deployment rejected: ${describeReportRejection(check.reason, { hasSecret: Boolean(process.env.RESUX_HALAL_REPORT_SIGNING_SECRET), authenticatedSignature: onDiskReportSignatureIsAuthenticated(outDir), requireAuthenticated: true, requirementRecorded: readOnDiskReport(outDir)?.requireAuthenticated === true, reportPresent: onDiskReportIsPresent(outDir), neverScannedMarker: false, requiredBy: "deploy" })}\x1b[0m`,
    );
    process.exit(1);
  }
}
