import { scanProject } from "./scanner/scanProject.js";
import { scanBuiltOutputParts, withBuiltOutputReviewPolicy } from "./scanner/scanBuiltOutput.js";
import { scanDomains } from "./scanner/scanDomains.js";
import { evaluateRules } from "./rules/defaultBlockedRules.js";
import { scanNamedVariants } from "./rules/scanVariants.js";
import { isSecondOpinionEnabled, runSecondOpinion } from "./ai/secondOpinion.js";
import { loadProjectPolicy } from "./config.js";
import { formatTerminalReport } from "./report/formatTerminalReport.js";
import { generateHalalReport } from "./report/generateHalalReport.js";
import { describeReportSigningSecretProblem } from "./report/signReport.js";
import { resolveProjectName } from "./review/projectName.js";
import { createReviewEvidenceHash } from "./review/signedReviewFile.js";
import { verifyReviewApproval } from "./review/verifyReviewApproval.js";
import { checkOnDiskReportSignature } from "./tamper/verifyReportSignature.js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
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
  // Checked here rather than inside the signer, which throws and would surface as a stack trace.
  const signingSecretProblem = describeReportSigningSecretProblem(signingSecret);
  if (signingSecretProblem) {
    console.error(
      `\x1b[31m[resux-halal-core] Build failed: the Halal report cannot be signed. ${signingSecretProblem} Set a longer value in your environment or .env file, or unset it to build with an ephemeral secret.\x1b[0m`,
    );
    process.exit(1);
  }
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
  let report: ReturnType<typeof generateHalalReport>;
  try {
    report = generateHalalReport(scanned, policy, outDir, {
      requireAuthenticated: requireAuth,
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
 * Final build pass over `.output`: the source scan skips node_modules, so this is
 * what sees bundled dependency code. Hits are review-required, never an automatic
 * block (libraries can contain dictionary words), and the signed review file
 * covers them. Off with `halalAI.scanBuiltOutput: false`.
 */
export async function enforceBuiltOutputGuard(appRoot: string, outDir?: string): Promise<void> {
  const policy = await loadProjectPolicy(appRoot);
  if (policy.halalAI?.scanBuiltOutput === false) {
    return;
  }

  const { appTexts: outputTexts, dependencyTexts } = scanBuiltOutputParts(appRoot, outDir);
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
  if (!checkReview.approved) {
    console.error(formatTerminalReport(report));
    const located = printBuiltOutputHitLocations(appRoot, report, console.error);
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
}

/** Characters that make up a generated name in built output: a hash, a build id, a chunk name. */
const GENERATED_NAME_CHAR = /[A-Za-z0-9_$-]/;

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
  if (tokenLength <= length) {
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

/**
 * Names the transform that produced a hit the raw file does not contain, and where inside that transform it sits.
 * The matched letters stay masked like every other hit location: the point is to hand the developer an offset they can
 * look at, not to print the match again. Without this the report can only say "a normalized form of the text", which
 * is unactionable when the transform is what invented the sequence.
 */
function describeNormalizedHit(appRoot: string, file: string, needles: string[]): string {
  let raw: string;
  try {
    raw = readFileSync(path.join(appRoot, file), "utf8");
  } catch {
    return "could not be read again";
  }
  for (const variant of scanNamedVariants(raw)) {
    if (variant.kind === "raw") {
      continue;
    }
    const haystack = variant.text.toLowerCase();
    for (const needle of needles) {
      const at = haystack.indexOf(needle);
      if (at === -1) {
        continue;
      }
      const start = Math.max(0, at - NORMALIZED_HIT_WINDOW);
      const end = Math.min(variant.text.length, at + needle.length + NORMALIZED_HIT_WINDOW);
      const window = `${printableWindow(variant.text.slice(start, at))}${"*".repeat(needle.length)}${printableWindow(variant.text.slice(at + needle.length, end))}`;
      const prefix = start > 0 ? "…" : "";
      const suffix = end < variant.text.length ? "…" : "";
      return `no offset in the raw text; the hit came from the "${variant.kind}" variant at offset ${at}: "${prefix}${window}${suffix}"`;
    }
  }
  return "no offset in the raw file (the hit came from a normalized form of the text)";
}

export function printBuiltOutputHitLocations(
  appRoot: string,
  report: { matchedFiles: string[]; matchedSnippets: string[] },
  log: (message: string) => void,
): BuiltOutputHitLocations {
  const result: BuiltOutputHitLocations = { located: 0, generatedOnly: true };
  const files = report.matchedFiles.filter((file) => file.startsWith(".output/")).slice(0, MAX_LOCATED_FILES);
  if (files.length === 0) {
    return result;
  }
  const needles = Array.from(new Set(report.matchedSnippets.map((snippet) => snippet.toLowerCase()).filter((snippet) => snippet.length > 0)));
  const lines = ["[resux-halal-core] Where the built-output hits are (file and character offset; the matched letters are masked):"];
  for (const file of files) {
    let raw: string;
    try {
      raw = readFileSync(path.join(appRoot, file), "utf8").toLowerCase();
    } catch {
      lines.push(`- ${file}: could not be read again`);
      continue;
    }
    const offsets: number[] = [];
    for (const needle of needles) {
      let from = 0;
      for (let at = raw.indexOf(needle, from); at !== -1 && offsets.length < MAX_OFFSETS_PER_FILE; at = raw.indexOf(needle, from)) {
        offsets.push(at);
        from = at + needle.length;
      }
    }
    offsets.sort((a, b) => a - b);
    if (offsets.length === 0) {
      lines.push(`- ${file}: ${describeNormalizedHit(appRoot, file, needles)}`);
      continue;
    }
    const spans = offsets.map((offset) => {
      const needle = needles.find((candidate) => raw.startsWith(candidate, offset)) ?? "";
      const span = describeBuiltOutputSpan(raw, offset, needle.length);
      result.located += 1;
      if (!span.generated) {
        result.generatedOnly = false;
      }
      return span.text;
    });
    lines.push(`- ${file}: ${spans.join("; ")}, of ${raw.length} characters`);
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
    return "Every located hit sits inside a generated name (a content hash or build id), not in text anyone wrote, so the scan matched the name by chance. Changing that chunk's code produces a different name; you can also approve it with a signed review-approval.json, or turn this pass off with halalAI.scanBuiltOutput: false.";
  }
  return "The hits are in .output, which bundles code the project did not write; approve them with a signed review-approval.json, or turn this pass off with halalAI.scanBuiltOutput: false.";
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
