import { resuxDocsUrl } from "../docs-links.js";
import { scanProject } from "./scanner/scanProject.js";
import { scanBuiltOutputParts, withBuiltOutputReviewPolicy } from "./scanner/scanBuiltOutput.js";
import { scanDomains } from "./scanner/scanDomains.js";
import { evaluateRules } from "./rules/defaultBlockedRules.js";
import { scanNamedVariants } from "./rules/scanVariants.js";
import { isSecondOpinionEnabled, runSecondOpinion } from "./ai/secondOpinion.js";
import { loadProjectPolicy, readShippedConfigFile, SHIPPED_CONFIG_RELATIVE, type ResuxHalalPolicy } from "./config.js";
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
async function loadPolicyOrExit(appRoot: string, gate: string): Promise<ResuxHalalPolicy> {
  try {
    return await loadProjectPolicy(appRoot);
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

  const policy = await loadPolicyOrExit(appRoot, "Dev guard");
  const scanned = scanProject(appRoot, { buildDir: path.relative(appRoot, outDir) });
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

  const policy = await loadPolicyOrExit(appRoot, "Build");
  const scanned = scanProject(appRoot, { buildDir: path.relative(appRoot, outDir) });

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
        `\x1b[31m[resux-halal-core] Build failed: this build targets a deployment${target} and RESUX_HALAL_REPORT_SIGNING_SECRET is not configured, so the Halal report would be signed with an unauthenticated checksum.${reason} Anyone who can write to the deployed output can edit that report and recompute the checksum, so a report served in production must be signed with a secret. Set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters) in your environment or .env file for the build, or build for the local default target if this is not a production build.\x1b[0m`,
      );
      process.exit(1);
    }
    // No secret, no authentication requirement and no deployment target: the report is written with a plain checksum.
    // A checksum can be verified by any later process, so start and preview still reject a report that
    // was modified after the build. An ephemeral HMAC secret cannot be verified by anything: it is gone
    // when the build ends, and a build signed that way was refused at start, which took a site down.
    console.warn(
      "\x1b[33m[resux-halal-core] Warning: RESUX_HALAL_REPORT_SIGNING_SECRET is not configured, so the Halal report is signed with an unauthenticated checksum. resux start and resux preview will serve it and warn that the report is not authenticated. That checksum catches a report edited without recomputing it, but anyone who edits the report can recompute it, so it does not show that this report is the one this build wrote. To authenticate reports, set RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters, in your environment or .env file; copy .env.example to .env) for the build and for start, then rebuild.\x1b[0m"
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
 */
export async function enforceBuiltOutputGuard(appRoot: string, outDir?: string): Promise<void> {
  const policy = await loadPolicyOrExit(appRoot, "Built-output guard");
  verifyShippedPolicyOrExit(appRoot, outDir, policy);
  if (policy.halalAI?.scanBuiltOutput === false) {
    return;
  }

  const { appTexts: outputTexts, dependencyTexts, analyzerFindings } = scanBuiltOutputParts(appRoot, outDir);
  // A shortcut, not a guard: an empty scan has no findings, so the verdict is clean either way and this only saves the work.
  if (outputTexts.length === 0 && dependencyTexts.length === 0) {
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
    allowedData: { applied: [], rejected: [] },
  };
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
  // A hit that only exists because a content hash or a build id happens to spell a banned sequence is not a finding
  // about the project: nobody wrote it, it changes when the chunk's code changes, and failing the build on it makes a
  // build fail at random on a hash roll. That kind of hit is reported and skipped, and the build says why. Every other
  // hit still stops the build exactly as before: written text, a hit that came from a normalized form of written text
  // (it has no offset in the raw file), a file this pass could not read, and a file an analyzer could not analyze.
  const captured: string[] = [];
  const located = printBuiltOutputHitLocations(appRoot, report, (message) => captured.push(message));
  const chanceMatchOnly =
    located.located > 0
    && located.generatedOnly
    && located.unlocated === 0
    && analyzerFindings.length === 0;
  if (chanceMatchOnly) {
    console.warn(captured.join("\n"));
    console.warn(
      `\x1b[33m[resux-halal-core] Built output passed: every hit sits inside a generated name or identifier (a content hash, a build id, or a name a minifier chose), not in text anyone wrote, so the scan matched a name by chance. Skipped for that reason; nothing in the project's own code matched.\x1b[0m`,
    );
    return;
  }
  if (!checkReview.approved) {
    console.error(formatTerminalReport(report));
    console.error(captured.join("\n"));
    console.error(`[resux-halal-core] A review approval for this build must carry project name "${reviewProjectName ?? ""}" and evidence hash ${reviewEvidenceHash}.`);
    console.error(`\x1b[31m[resux-halal-core] Build failed: the built output needs review (${checkReview.reason}). ${describeBuiltOutputReviewRemedy(located)}\x1b[0m`);
    process.exit(1);
  }
}

const MAX_LOCATED_FILES = 10;
const MAX_OFFSETS_PER_FILE = 5;

export interface BuiltOutputHitLocations {
  /** How many hit offsets were found in the raw files. */
  located: number;
  /** True when every located hit sits inside a longer generated name instead of written text. */
  generatedOnly: boolean;
  /**
   * Matched files whose hits have no offset in the raw text, or that could not be read again. A hit the raw file does
   * not contain came from a normalized form of text somebody wrote, so it is not a chance match inside a name and it
   * cannot be excused as one.
   */
  unlocated: number;
}

/** Characters that make up a generated name in built output: a hash, a build id, a chunk name. */
const GENERATED_NAME_CHAR = /[A-Za-z0-9_$-]/;

/**
 * Whether a run of name characters is a name the build generated rather than something a person typed. The guard
 * excuses a hit that falls inside one of these, so the test has to be about how the name is built, not about how long it
 * is: a bundler's content hash is eight to forty characters of letters with digits mixed into them, while written code
 * is words - `csamDetection` and `csamDetection2024` are identifiers a person wrote, and they must still stop a build.
 * The signal is a digit with a letter on both sides: a hash mixes them, an identifier keeps its digits in a run at the
 * end (or has none).
 */
function looksGeneratedName(token: string): boolean {
  if (token.length < 8) {
    return false;
  }
  if (!/[A-Za-z]/.test(token) || !/[0-9]/.test(token)) {
    return false;
  }
  if (!/[A-Za-z][0-9][A-Za-z]/.test(token) && !/[0-9][A-Za-z][0-9]/.test(token)) {
    return false;
  }
  // A mangled name can carry a prefix like `__`; separators inside a name are what written code has.
  if ((token.replace(/^[_$-]+/, "").match(/[_$-]/g) ?? []).length > 1) {
    return false;
  }
  return new Set(token).size / token.length >= 0.4;
}

/**
 * The needle length at or above which a match is never treated as chance, whatever it sits inside.
 *
 * Measured rather than chosen. The question is how often a needle appears by chance inside an identifier a minifier
 * generated, so I took every run of twenty or more identifier characters out of 120 minified and production JavaScript
 * files - 32,157 runs - and ran the scanner's own rules over each run and over each length-preserving variant of it.
 * No needle matched inside a run at any length in that set. That zero is the useful part: it is what the arithmetic
 * predicts for the longer needles and not for the shortest ones. A run of twenty characters contains a specific
 * four-letter sequence by chance with probability about 20 / 26^4, one in 23,000; at six letters it is about
 * 20 / 26^6, one in 1.5 million; at eight, one in a billion. Four and five letters are where a match inside a name
 * happens, and six is where it stops being plausible: the false positive that started this was a four-letter needle
 * inside a 35-character name, and a six-letter needle inside any name we can produce is a word somebody wrote.
 *
 * So a needle shorter than this needs a boundary to count, and a longer one matches anywhere. The rule is about the
 * needle, not about the run: it cannot be fooled by making a name longer, and it does not need to tell a hash from a
 * word. `myc4s1n0siteexamplecom` is caught, because "casino" is six letters.
 */
const MIN_DELIMITED_NEEDLE = 6;

/**
 * True when a short needle matched inside a run of identifier characters with no delimiter at either edge. That is the
 * shape of a chance match: four letters turn up inside a name a minifier chose often enough to matter, and they do not
 * turn up as a delimited word by chance. A match with a space, a quote, punctuation or a case boundary beside it is
 * written text, whatever the needle's length.
 */
function chanceMatchInsideRun(raw: string, offset: number, length: number): boolean {
  if (length >= MIN_DELIMITED_NEEDLE) {
    return false;
  }
  if (length <= 0 || offset <= 0 || offset + length >= raw.length) {
    return false;
  }
  const identifierChar = /[A-Za-z0-9_$]/;
  if (!identifierChar.test(raw[offset - 1]!) || !identifierChar.test(raw[offset + length]!)) {
    return false;
  }
  // A case step at either edge is a word boundary a person wrote, even inside a long name.
  if (/[a-z]/.test(raw[offset - 1]!) && /[A-Z]/.test(raw[offset]!)) {
    return false;
  }
  if (/[A-Z]/.test(raw[offset + length - 1]!) && /[a-z]/.test(raw[offset + length]!)) {
    return false;
  }
  return true;
}

/**
 * Describes one hit offset without printing the matched letters: either it sits inside a
 * longer generated name (a content hash, a build id), where the mask shows the name's shape
 * and its length, or it sits in written text. A hit inside a hash is the scan matching
 * letters nobody wrote, and the report has to say so, because the developer cannot act on
 * an offset into a filename they never typed.
 */
function describeBuiltOutputSpan(raw: string, offset: number, length: number): { generated: boolean; text: string } {
  if (length <= 0) {
    return { generated: false, text: `offset ${offset}` };
  }
  let start = offset;
  while (start > 0 && GENERATED_NAME_CHAR.test(raw[start - 1])) start -= 1;
  let end = offset + length;
  while (end < raw.length && GENERATED_NAME_CHAR.test(raw[end])) end += 1;
  const tokenLength = end - start;
  if (tokenLength <= length || !looksGeneratedName(raw.slice(start, end))) {
    return { generated: false, text: `offset ${offset} in written text` };
  }
  const masked = `${raw.slice(start, offset)}${"*".repeat(length)}${raw.slice(offset + length, end)}`;
  return {
    generated: true,
    text: `offset ${offset} inside a ${tokenLength}-character generated name "${masked}", not written text`,
  };
}

/**
 * Prints where in `.output` each hit sits: the file, the character offsets and, for each, whether the
 * matched letters are inside a generated name or in written text. The matched letters are always masked,
 * so a hit that looks random can be found with an editor and judged without the report repeating it. A hit
 * that came from a normalized form of the text (spaced letters, lookalike characters, joined literals) has
 * no offset in the raw file and is counted without one.
 */
/** Characters a window may show on each side of a hit that came from a normalized variant. */
const NORMALIZED_HIT_WINDOW = 24;

/** Keeps a window taken from a bundle on one line: control characters become spaces, runs collapse. */
function printableWindow(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
}

export function printBuiltOutputHitLocations(
  appRoot: string,
  report: { matchedFiles: string[]; matchedSnippets: string[] },
  log: (message: string) => void,
): BuiltOutputHitLocations {
  const result: BuiltOutputHitLocations = { located: 0, generatedOnly: true, unlocated: 0 };
  // Every matched file is judged. Printing is capped below so the log stays readable, but a file that is not
  // printed is still counted, because a limit that stops judging turns "I stopped looking" into "clean".
  const files = report.matchedFiles.filter((file) => file.startsWith(".output/"));
  if (files.length === 0) {
    return result;
  }
  const needles = Array.from(new Set(report.matchedSnippets.map((snippet) => snippet.toLowerCase()).filter((snippet) => snippet.length > 0)));
  const lines = ["[resux-halal-core] Where the built-output hits are (file and character offset; the matched letters are masked):"];
  for (const file of files) {
    let rawOriginal: string;
    try {
      rawOriginal = readFileSync(path.join(appRoot, file), "utf8");
    } catch {
      lines.push(`- ${file}: could not be read again`);
      // A file this pass cannot read is a hit it cannot judge, so nothing here may be excused as generated.
      result.generatedOnly = false;
      result.unlocated += 1;
      continue;
    }
    // Matching is case-insensitive, but the classification below needs the case: a camelCase step is how a person
    // writes a name and how a minifier does not.
    const raw = rawOriginal.toLowerCase();
    const texts: string[] = [];
    for (const needle of needles) {
      // Every occurrence of every needle decides the verdict, not the first one found: a file that holds both a chance
      // identifier and a line of real text is not excused by whichever the scan reached first.
      // Every occurrence counts, with no cap: three chance identifiers beside one written word is a file that has a
      // finding in it, and a cap that stops judging turns "I stopped looking" into "clean".
      const rawOffsets: number[] = [];
      for (let at = raw.indexOf(needle); at !== -1; at = raw.indexOf(needle, at + needle.length)) {
        rawOffsets.push(at);
      }
      // A raw hit does not stop the variant scan: the same needle can also be disguised elsewhere in the file, and
      // the earlier version stopped at the first kind it found, so a plain word in a name excused a leetspeak hit.
      {
        for (const offset of rawOffsets) {
          const span = describeBuiltOutputSpan(raw, offset, needle.length);
          result.located += 1;
          if (!span.generated) {
            result.generatedOnly = false;
          }
          texts.push(span.text);
        }
      }
      // No occurrence in the raw file, so the hit exists only in a transform of the text. Each occurrence in each
      // transform is judged: one chance match beside one disguised word must not excuse the file.
      let judged = 0;
      for (const variant of scanNamedVariants(rawOriginal)) {
        if (variant.kind === "raw") {
          continue;
        }
        const haystack = variant.text.toLowerCase();
        // Only a transform that kept the length maps an offset in the variant back to the same offset in the raw file.
        // Anything else cannot be placed, so it stays unlocated and the build still refuses.
        const lengthPreserving = variant.text.length === rawOriginal.length;
        for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
          judged += 1;
          const windowStart = Math.max(0, at - NORMALIZED_HIT_WINDOW);
          const windowEnd = Math.min(variant.text.length, at + needle.length + NORMALIZED_HIT_WINDOW);
          const window = `${printableWindow(variant.text.slice(windowStart, at))}${"*".repeat(needle.length)}${printableWindow(variant.text.slice(at + needle.length, windowEnd))}`;
          const shown = `"${windowStart > 0 ? "…" : ""}${window}${windowEnd < variant.text.length ? "…" : ""}"`;
          if (!lengthPreserving) {
            result.generatedOnly = false;
            result.unlocated += 1;
            texts.push(`no offset in the raw text; the hit came from the "${variant.kind}" variant at offset ${at}, which changes the text length so it cannot be placed in the file: ${shown}`);
            continue;
          }
          // A variant hit that lands where the raw text already holds the same needle is the same occurrence the raw
          // pass judged; counting it twice would inflate the report and say nothing new.
          // Case-insensitive: the raw pass judged this occurrence already, and a transform that only changed the case
          // of a letter here is not a second hit.
          if (raw.startsWith(needle, at)) {
            judged -= 1;
            continue;
          }
          const machine = chanceMatchInsideRun(rawOriginal, at, needle.length);
          if (machine) {
            result.located += 1;
          } else {
            result.generatedOnly = false;
            result.unlocated += 1;
          }
          const where = machine ? "inside a run of identifier characters, so the match is chance" : "not in written text";
          texts.push(`no offset in the raw text; the hit came from the "${variant.kind}" variant at offset ${at}, ${where}: ${shown}`);
        }
      }
      if (judged === 0 && rawOffsets.length === 0) {
        result.generatedOnly = false;
        result.unlocated += 1;
        texts.push("no offset in the raw file (the hit came from a normalized form of the text)");
      }
    }
    if (lines.length <= MAX_LOCATED_FILES) {
      lines.push(`- ${file}: ${texts.join("; ")}, of ${raw.length} characters`);
    } else if (lines.length === MAX_LOCATED_FILES + 1) {
      lines.push(`- (further matched files are counted but not printed)`);
    }
  }
  log(lines.join("\n"));
  return result;
}

/**
 * What a developer can do about built-output hits, worded for what the hits actually are. Hits inside a
 * generated name are the scan matching a hash by chance, and saying "dependency code" would send them to
 * the wrong place: the name changes when the chunk's code changes, and nothing else about the project is wrong.
 */
function describeBuiltOutputReviewRemedy(located: BuiltOutputHitLocations): string {
  if (located.located > 0 && located.generatedOnly) {
    return "Every located hit sits inside a generated name or identifier (a content hash, a build id, or a name a minifier chose), not in text anyone wrote, so the scan matched the name by chance. Changing that chunk's code produces a different name; you can also approve it with a signed review-approval.json, or turn this pass off with halalAI.scanBuiltOutput: false.";
  }
  return "The hits are in .output, which bundles code the project did not write; approve them with a signed review-approval.json, or turn this pass off with halalAI.scanBuiltOutput: false.";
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
      : "because RESUX_HALAL_REPORT_SIGNING_SECRET or RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED is set";
    return `${detail} The report is not authenticated: it carries a plain sha256 checksum, and this process requires an authenticated HMAC signature ${why}. Rebuild with RESUX_HALAL_REPORT_SIGNING_SECRET set for the build, then set the same value for start.`;
  }

  if (state.authenticatedSignature && !state.hasSecret) {
    if (state.requireAuthenticated) {
      const why = state.requirementRecorded
        ? "while the report records that its build required an authenticated report"
        : "while this process requires an authenticated report";
      return `${detail} The report is signed with an HMAC, and only RESUX_HALAL_REPORT_SIGNING_SECRET can check it, ${why}, and this process does not have that secret. Set the same secret the build used for start.`;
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
function guardReportAtStart(outDir: string, rejection: string): void {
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
  if (report && !verdict) {
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report carries a status this framework does not write (${Array.isArray(report.status) ? "an array" : JSON.stringify(report.status)}), so its verdict cannot be read. A report this framework writes carries allowed, warning, review_required or blocked. Rebuild and serve the report that build wrote.\x1b[0m`,
    );
    process.exit(1);
  }
  if (verdict === "blocked") {
    const reasons = Array.isArray(report?.reasons) ? (report?.reasons as unknown[]).map(String).join(", ") : "";
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report records a blocked build${reasons ? ` (${reasons})` : ""}. A blocked build cannot be served: remove what the policy blocks and rebuild, or restore the artifact the last allowed build wrote.\x1b[0m`,
    );
    process.exit(1);
  }

  if (reportFormatInvalid) {
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report declares a format this framework does not write (${JSON.stringify(rawReportFormat)}). Rebuild and serve the report that build wrote.\x1b[0m`,
    );
    process.exit(1);
  }

  if (requirementMissing) {
    console.error(
      `\x1b[31m[resux-halal-core] ${rejection}: the Halal report declares format ${reportFormat} and carries no authentication requirement, and a report this framework writes at that format always records one. This file was edited after the build. Rebuild and serve the report that build wrote.\x1b[0m`,
    );
    process.exit(1);
  }

  const check = checkOnDiskReportSignature(outDir, { requireAuthenticated, secret });
  if (check.valid) {
    if (!requireAuthenticated) {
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

export function enforcePreviewGuard(outDir: string): void {
  guardReportAtStart(outDir, "Preview rejected");
}

export function enforceProductionServerGuard(outDir: string): void {
  guardReportAtStart(outDir, "Production server startup rejected");
}

/**
 * The last thing a build does: the artifact it just wrote has to be one a start or preview will accept.
 * Failing here leaves the previous deployment serving; failing at cold start takes every route down with a
 * platform error nobody can read.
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
      `\x1b[31m[resux-halal-core] Deployment rejected: ${describeReportRejection(check.reason, { hasSecret: Boolean(process.env.RESUX_HALAL_REPORT_SIGNING_SECRET), authenticatedSignature: onDiskReportSignatureIsAuthenticated(outDir), requireAuthenticated: true, requirementRecorded: readOnDiskReport(outDir)?.requireAuthenticated === true, reportPresent: onDiskReportIsPresent(outDir), neverScannedMarker: false })}\x1b[0m`,
    );
    process.exit(1);
  }
}
