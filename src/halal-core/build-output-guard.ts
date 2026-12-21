import { readFileSync } from "node:fs";
import path from "node:path";
import { evaluateRules } from "./rules/defaultBlockedRules.js";
import { scanDomains } from "./scanner/scanDomains.js";
import { formatTerminalReport } from "./report/formatTerminalReport.js";
import { loadPolicyOrExit, verifyShippedPolicyOrExit } from "./enforce.js";
import { scanNamedVariants } from "./rules/scanVariants.js";
import { resolveProjectName } from "./review/projectName.js";
import { createReviewEvidenceHash } from "./review/signedReviewFile.js";
import { verifyReviewApproval } from "./review/verifyReviewApproval.js";

// The final build pass over `.output` and the location printing it needs. It lives here rather than in enforce.ts
// because the scanner it loads lazily imports typescript at module scope, and enforce.ts is imported statically by the
// server runtime - the startup guard lives there. While this pass sat in enforce.ts, a walk from the runtime entry
// reached the scanner, so the packaging either shipped the compiler to every function or dropped a package the artifact
// needed: 1.16.2 shipped without typescript and every route answered 500 with ERR_MODULE_NOT_FOUND. Nothing on the
// runtime entry's graph reaches the scanner now, even lazily.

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
