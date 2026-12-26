import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";
import { neutralizeBlobs } from "./neutralizeBlobs.js";
import { withoutBuildRootPath } from "../runtime/generatedShapes.js";
import { buildRootSpellings } from "../runtime/buildRoots.js";
import { foldDerivedStrings } from "./foldConstants.js";
import { findDynamicConstructs, type DynamicConstructFinding } from "./dynamicConstructs.js";
import { isAllowedDataFile, type DataAllowEntry, type DataAllowOutcome } from "./dataAllowlist.js";
import { compareCodeUnits } from "../../core/text.js";
import { isMissingPathError } from "./readErrors.js";

/**
 * Why a path was left out of the scan. A skip is legitimate - a gitignored folder is not part of what ships - but a skip
 * that leaves no trace is indistinguishable from a folder that was read and found clean, and the two are not the same
 * claim. Every skip is recorded in the report with one of these reasons.
 */
export type ScanSkipReason = "gitignored" | "generated output" | "node_modules" | "version control" | "symlink"
  | "embedded non-text data URI" | "generated hash or build ID" | "source map" | "dependency-only chunk (domains checked)"
  | "framework-owned literals" | "minifier-generated identifiers"
  // A record the scan could not use, named with what stopped it: a source map over its input caps, or an identifier
  // walk that stopped at one. The text was scanned, but not with the exclusion the record would have allowed - which is
  // a different statement from "this path was skipped", and the report has to be able to say it.
  | `source map not used: ${string}`
  | `identifier record not used: ${string}`
  // The built-output pass with no artefact to read. Not a path that was skipped: a pass that could not run, which the
  // report has to say instead of letting its silence read as clean.
  | `built-output pass did not run: ${string}`
  // The built-output pass read a directory its deploy target does not write to, because the target's own was absent.
  // Named rather than silent: a verdict from the wrong directory is not the verdict on the artefact that ships.
  | `built-output pass read a fallback root: ${string}`
  // A file past the analysis budget that was read in overlapping slices instead of being reported unanalyzed. Not an
  // exclusion: the note says how the scanner read it, so a reader never takes "allowed" for "read whole in one pass".
  | `analysed in slices: ${string}`;

export interface ScanSkip {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  reason: ScanSkipReason;
}

const IGNORE_DIR_REASONS = new Map<string, ScanSkipReason>([
  ["node_modules", "node_modules"],
  [".resux", "generated output"],
  [".nitro", "generated output"],
  [".output", "generated output"],
  ["dist", "generated output"],
  ["build", "generated output"],
  // A provider's own deployment output: Nitro writes a vercel build to `.vercel/output` and a netlify build to
  // `.netlify`, so neither is under `.output`. Left in the walk, the previous build's bundle is read as project source,
  // and its bundled dependencies trip the construct analyzer: a second `resux build` in the same tree failed on the
  // first build's output. The identifier walk already leaves both alone for the same reason.
  [".vercel", "generated output"],
  [".netlify", "generated output"],
  [".git", "version control"],
  [".github", "version control"],
]);

// Folders the build bundles. Inside them the scanner ignores neither .gitignore
// entries nor folders named "build" or "dist", because a file there still ends
// up in the build. node_modules, .git and the output folders stay skipped.
const SOURCE_DIRS = new Set([
  "pages",
  "components",
  "layouts",
  "server",
  "plugins",
  "middleware",
  "islands",
  "composables",
  "utils",
  "shared",
]);
// The same folders, minus `dist` and `build`: inside a bundled source folder those two are real source folders.
const ALWAYS_IGNORED_DIR_REASONS = new Map<string, ScanSkipReason>([
  ["node_modules", "node_modules"],
  [".resux", "generated output"],
  [".nitro", "generated output"],
  [".output", "generated output"],
  [".vercel", "generated output"],
  [".netlify", "generated output"],
  [".git", "version control"],
  [".github", "version control"],
]);

const SCAN_EXTENSIONS = new Set([
  ".ts",
  ".js",
  ".mjs",
  ".cjs",
  ".vue",
  ".html",
  ".json",
  ".md",
  ".txt",
  ".mts",
  ".cts",
  ".jsx",
  ".tsx",
  ".htm",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".svg",
  ".xml",
  ".yml",
  ".yaml",
  ".csv",
  ".toml",
  ".webmanifest",
  ".astro",
  ".svelte",
]);

// A file whose extension is not in SCAN_EXTENSIONS is still scanned when it is
// text. Binary is decided by content, not by name: the first bytes are checked
// against a few magic numbers and for NUL bytes, which text never contains.
const BINARY_SNIFF_BYTES = 8000;
const BINARY_MAGIC_NUMBERS: number[][] = [
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF
  [0x50, 0x4b, 0x03, 0x04], // ZIP and ZIP-based formats
  [0x1f, 0x8b], // gzip
  [0x52, 0x49, 0x46, 0x46], // RIFF (WAV, AVI, WebP)
  [0x77, 0x4f, 0x46, 0x46], // WOFF
  [0x77, 0x4f, 0x46, 0x32], // WOFF2
  [0x4f, 0x74, 0x74, 0x4f], // OpenType font
  [0x00, 0x00, 0x01, 0x00], // ICO
];

// A file is scanned in full, in chunks of CHUNK_BYTES that overlap a little so a
// word on a chunk edge is still seen. No part of a file is skipped. A file over
// MAX_FILE_BYTES cannot be scanned safely, so the scan stops with an error and the
// build fails, instead of leaving the middle of the file unchecked.
const CHUNK_BYTES = 100_000;
const CHUNK_OVERLAP_BYTES = 256;
export const MAX_FILE_BYTES = 100_000_000;
const UNSUPPORTED_GLOB_TOKENS = ["[", "]", "{", "}"];

export interface ScanResult {
  file: string;
  text: string;
}

interface IgnoreRule {
  pattern: string;
  negated: boolean;
  anchored: boolean;
  hasSlash: boolean;
  hasGlob: boolean;
  /** Why a path this rule excludes is excluded: a `.gitignore` entry, or a build directory the project declared. */
  reason: ScanSkipReason;
}

interface ScanContext {
  realRoot: string;
  /**
   * The project root, which a build writes into what it produces; blanked where it appears, like a generated hash.
   *
   * Every spelling of it, not one: the root the build was handed and the real path it resolves to are two strings for
   * one directory whenever the root is reached through a link, which is how macOS answers its own temporary directory
   * (`/var/folders/...` for a realpath of `/private/var/folders/...`). Blanking one spelling left the other in the text
   * and the rule read it, which is a clean build passing on Linux and failing on macOS.
   */
  appRootSpellings: string[];
  ignoreRules: IgnoreRule[];
  visitedDirectories: Set<string>;
  /** Real paths already read through a symlink, so one target is scanned once however many links reach it. */
  visitedFiles: Set<string>;
  results: ScanResult[];
  allowEntries: Map<string, DataAllowEntry>;
  allowOutcome: DataAllowOutcome;
  skips: ScanSkip[];
  // Turns the dynamic-construct check on and collects what it finds. Left undefined, the check does not run.
  dynamicFindings?: DynamicConstructFinding[];
  // Carries only "this file could not be analyzed", so a caller can record that without turning the construct check on.
  analyzerFindings?: DynamicConstructFinding[];
  textFilter?: (text: string, relativePath: string) => string | null;
}

export interface ScanContentOptions {
  /**
   * Collects every path the scan left out, with the reason. A caller that passes no sink gets the same files it got
   * before; the record exists so the report can say what was not read instead of saying nothing about it.
   */
  skips?: ScanSkip[];
  /**
   * Paths excluded because a build wrote them: the build directory the project configured, and the Nitro output. They
   * are excluded like a `.gitignore` entry, but they are not one, and the record says which.
   */
  generatedPaths?: Iterable<string>;
}

export function scanContentFiles(
  dir: string,
  appRoot: string,
  ignoredPaths: Set<string> = new Set(),
  allowEntries: Map<string, DataAllowEntry> = new Map(),
  allowOutcome: DataAllowOutcome = { applied: [], rejected: [] },
  dynamicFindings?: DynamicConstructFinding[],
  textFilter?: (text: string, relativePath: string) => string | null,
  analyzerFindings?: DynamicConstructFinding[],
  options: ScanContentOptions = {},
): ScanResult[] {
  const results: ScanResult[] = [];
  const roots = resolveScanRoots(dir, appRoot);
  if (!roots) {
    return results;
  }

  const context: ScanContext = {
    realRoot: roots.realRoot,
    appRootSpellings: buildRootSpellings(appRoot, dir),
    ignoreRules: [
      ...createIgnoreRules(ignoredPaths, "gitignored"),
      ...createIgnoreRules(options.generatedPaths ?? [], "generated output"),
    ],
    visitedDirectories: new Set<string>(),
    visitedFiles: new Set<string>(),
    results,
    allowEntries,
    allowOutcome,
    skips: options.skips ?? [],
    dynamicFindings,
    analyzerFindings,
    textFilter,
  };

  traverseDirectory(roots.realStart, context);
  return results;
}

function resolveScanRoots(
  dir: string,
  appRoot: string,
): { realRoot: string; realStart: string } | null {
  // A root that is not there used to return no files, and a scan with no files passes every rule. The scanner says
  // so instead: a caller that means "there is nothing to scan here" checks first, as the built-output scan does for
  // a project with no .output.
  for (const [label, target] of [["scan directory", dir], ["project root", appRoot]] as const) {
    if (!existsSync(target)) {
      throw new Error(
        `[resux-halal-core] Cannot scan ${target}: the ${label} does not exist. `
        + "Halal Core does not report a project it could not read as clean.",
      );
    }
  }

  let realRoot: string;
  let realStart: string;
  try {
    realRoot = realpathSync(appRoot);
    realStart = realpathSync(dir);
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${dir}: the scan root could not be resolved (${describeError(error)}). `
      + "Halal Core does not report a project it could not read as clean.",
    );
  }
  // A scan directory outside the project is the caller's own scope, not a read failure: it scans nothing.
  return isPathInside(realRoot, realStart) ? { realRoot, realStart } : null;
}

function traverseDirectory(currentDir: string, context: ScanContext): void {
  const realDirectory = resolveDirectory(currentDir, context);
  if (!realDirectory) {
    return;
  }

  const files = readDirectory(realDirectory);

  for (const file of files) {
    scanEntry(realDirectory, file, context);
  }
}

function resolveDirectory(currentDir: string, context: ScanContext): string | null {
  let realDirectory: string;
  try {
    realDirectory = realpathSync(currentDir);
  } catch (error) {
    // Two different things used to land here as one null: a directory that resolves cleanly to somewhere outside the
    // project, which is a legitimate skip, and a directory that cannot be resolved at all, whose contents would go
    // unscanned. Only the second is a read failure, and it is the one that must not read as clean. A directory that
    // was listed and is gone by the time it is resolved is neither: there is nothing left inside it to inspect.
    if (!existsSync(currentDir)) {
      return null;
    }
    throw new Error(
      `[resux-halal-core] Cannot scan ${currentDir}: the directory exists but could not be resolved (${describeError(error)}). `
      + "Halal Core does not skip a directory it could not resolve, because every file inside it would go unscanned.",
    );
  }

  if (!isPathInside(context.realRoot, realDirectory)
    || context.visitedDirectories.has(realDirectory)) {
    return null;
  }

  context.visitedDirectories.add(realDirectory);
  return realDirectory;
}

function readDirectory(directory: string): string[] {
  try {
    return readdirSync(directory).sort(compareCodeUnits);
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${directory}: the directory could not be read (${describeError(error)}). `
      + "Halal Core does not skip a folder it cannot read, because every file inside it would go unscanned.",
    );
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scanEntry(realDirectory: string, file: string, context: ScanContext): void {
  const fullPath = path.join(realDirectory, file);
  const relativePath = normalizeRelativePath(path.relative(context.realRoot, fullPath));
  let stats = readStats(fullPath);
  if (stats.isSymbolicLink()) {
    const target = resolveLinkTarget(fullPath, relativePath, context);
    if (!target) {
      return;
    }
    stats = target;
  }
  const skipReason = ignoreReasonFor(file, relativePath, context.ignoreRules, stats.isDirectory());
  if (skipReason) {
    // Recorded, not just dropped: a folder that is skipped by rule and a folder that was read and found clean both
    // leave the same report, and the reader cannot tell them apart without this line.
    context.skips.push({ path: relativePath, reason: skipReason });
    return;
  }
  if (stats.isDirectory()) {
    traverseDirectory(fullPath, context);
    return;
  }
  if (!isScannableFile(stats, file, fullPath)) {
    return;
  }
  // One target is read once, whichever path reached it first: a file and a symlink to it are the same content, and a
  // scan that counted it twice would report the same text twice.
  const realFile = realpathSync(fullPath);
  if (context.visitedFiles.has(realFile)) {
    return;
  }
  context.visitedFiles.add(realFile);


  if (isAllowedDataFile(fullPath, relativePath, stats.size, context.allowEntries, context.allowOutcome)) {
    return;
  }

  const rawText = readScannableText(fullPath, stats.size, relativePath);
  if (rawText === null) {
    return;
  }
  let text: string | null;
  try {
    text = context.textFilter ? context.textFilter(rawText, relativePath) : rawText;
  } catch (error) {
    // A filter that cannot prepare the text used to surface as a bare stack overflow with no file named. The file is
    // the one thing the operator needs, and a file the scanner could not prepare is not a file it may skip.
    throw new Error(
      `[resux-halal-core] Cannot scan ${relativePath}: the text could not be prepared for the scan (${describeError(error)}). `
      + "Halal Core does not skip a file it could not prepare, because its content would go unscanned.",
    );
  }
  if (text === null) {
    return;
  }
  const analyzerSink = context.analyzerFindings ?? context.dynamicFindings;
  // A blob whose decoded bytes are not text is content the scan never read. It is recorded once per file, naming the
  // file, because a clean verdict for a file the scanner could not read is the failure this whole scanner exists to
  // prevent. A caller with no sink to record it in gets the old behaviour rather than a throw.
  const undecodableBlobs: string[] = [];
  let containsNonTextDataUri = false;
  // The build's own absolute paths are machine values, like the hashes the built-output pass blanks: a project root
  // written into a chunk is not text the project wrote, and a temporary directory named at random has already matched
  // the child-safety rule in 20 files of one clean build. Blanked here, so both passes - the source scan and the
  // built-output scan, which reaches this through its text filter - read the same text.
  const neutralized = withoutBuildRootPath(
    neutralizeBlobs(text, (detail) => undecodableBlobs.push(detail), () => { containsNonTextDataUri = true; }),
    ...context.appRootSpellings,
  );
  if (containsNonTextDataUri) context.skips.push({ path: relativePath, reason: "embedded non-text data URI" });
  for (const chunk of splitIntoChunks(neutralized)) {
    context.results.push({ file: relativePath, text: chunk });
  }
  if (analyzerSink && undecodableBlobs.length > 0) {
    const unique = [...new Set(undecodableBlobs)];
    analyzerSink.push({
      file: relativePath,
      construct: `embedded data the scanner could not read (${undecodableBlobs.length} in this file)`,
      snippet: unique.join("; "),
    });
  }
  // Words the code builds at run time from literals ("ca" + "sino", atob("...")).
  // A file an analyzer cannot read is not clean: it becomes a review finding naming the file, the same as a construct
  // the scanner cannot compute. With nowhere to record it, the analyzer refuses instead of passing the file.
  // A caller that collects construct findings takes the analyzer failures in the same list; a caller that only wants
  // the analyzer failures, as the built-output scan does, passes that sink alone.
  const analyzerFailure = analyzerSink
    ? (message: string): void => {
      analyzerSink.push({
        file: relativePath,
        construct: "source the analyzer could not read",
        snippet: message,
      });
    }
    : undefined;
  if (context.dynamicFindings) {
    // The relative path, not the entry name: a finding that said "index.mjs" with no directory sent readers looking at
    // the wrong file for an hour, and the built-output pass filters these findings by the path the build wrote them to.
    context.dynamicFindings.push(...findDynamicConstructs(relativePath, text, analyzerFailure));
  }
  const derived = foldDerivedStrings(file, text, analyzerFailure, (note) => {
    context.skips.push({ path: relativePath, reason: `analysed in slices: ${note}` });
  });
  if (derived.length > 0) {
    for (const chunk of splitIntoChunks(derived.join("\n"))) {
      context.results.push({ file: relativePath, text: chunk });
    }
  }
}

function readScannableText(file: string, size: number, relativePath: string): string | null {
  if (size > MAX_FILE_BYTES) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${relativePath}: it is ${Math.ceil(size / 1_000_000)} MB and the limit is ${MAX_FILE_BYTES / 1_000_000} MB. `
      + "Halal Core does not skip part of a file. Remove the file, shrink it, or move it out of the project.",
    );
  }
  const text = readFileRange(file, 0, size);
  if (text === null) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${relativePath}: the file could not be read. `
      + "Halal Core does not skip a file it cannot read, because its content would go unscanned.",
    );
  }
  return text;
}

export function splitIntoChunks(text: string): string[] {
  if (text.length <= CHUNK_BYTES) {
    return [text];
  }
  const chunks: string[] = [];
  const step = CHUNK_BYTES - CHUNK_OVERLAP_BYTES;
  for (let start = 0; start < text.length; start += step) {
    chunks.push(text.slice(start, start + CHUNK_BYTES));
    if (start + CHUNK_BYTES >= text.length) {
      break;
    }
  }
  return chunks;
}

function readStats(file: string): Stats {
  try {
    return lstatSync(file);
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${file}: the entry could not be read (${describeError(error)}). `
      + "Halal Core does not skip a file it cannot read.",
    );
  }
}

/**
 * What a symlink contributes to the scan.
 *
 * A symlink used to be dropped without a word, and a module imported through one is still bundled and shipped by the
 * build: content nothing read, in a report that says the project is clean. So a link whose target is inside the project
 * is followed and its content is scanned, deduplicated by the target's real path; a link that leaves the project is
 * recorded as a skip and its content is not read, and the build refuses to inline a module through it.
 */
function resolveLinkTarget(fullPath: string, relativePath: string, context: ScanContext): Stats | null {
  let target: string;
  try {
    target = realpathSync(fullPath);
  } catch (error) {
    if (isMissingPathError(error)) {
      // A dangling link ships nothing, so there is no content to read and the record says why it was left out.
      context.skips.push({ path: relativePath, reason: "symlink" });
      return null;
    }
    throw new Error(
      `[resux-halal-core] Cannot scan ${relativePath}: the symlink could not be resolved (${describeError(error)}). `
      + "Halal Core does not skip a link it could not resolve, because whatever it points at would go unscanned.",
    );
  }

  if (!isPathInside(context.realRoot, target)) {
    context.skips.push({ path: relativePath, reason: "symlink" });
    return null;
  }

  return readStats(target);
}

function ignoreReasonFor(
  file: string,
  relativePath: string,
  ignoreRules: IgnoreRule[],
  isDirectory: boolean,
): ScanSkipReason | null {
  if (isInsideSourceDir(relativePath)) {
    return ALWAYS_IGNORED_DIR_REASONS.get(file) ?? null;
  }

  const directoryReason = IGNORE_DIR_REASONS.get(file);
  if (directoryReason) {
    return directoryReason;
  }

  const rule = effectiveIgnoreRule(relativePath, ignoreRules);
  if (!rule) {
    return null;
  }

  // A later negated rule may re-include a descendant. Continue traversing
  // ignored user directories in that case, while still filtering each entry.
  if (isDirectory && ignoreRules.some((candidate) => candidate.negated)) {
    return null;
  }

  return rule.reason;
}

/**
 * Why the content scan does not read this file, or null when it does.
 *
 * The build asks this before it inlines a module. A module the scan never reads would ship in a bundle while the report
 * says the project is clean, which is the one thing this scanner exists to prevent, so the answer is used to refuse the
 * build rather than to describe it afterwards. The rules are the scan's own: the same ignore reasons, the same root, the
 * same idea of a readable file.
 */
export function contentScanSkipReasonFor(
  projectRoot: string,
  file: string,
  ignoredPaths: Iterable<string> = [],
  generatedPaths: Iterable<string> = [],
): string | null {
  const realRoot = realpathSync(projectRoot);
  const absolute = path.resolve(file);
  const relativePath = normalizeRelativePath(path.relative(path.resolve(projectRoot), absolute));
  const realFile = realpathSync(absolute);

  if (!isPathInside(realRoot, realFile)) {
    return "it resolves outside the project root, through a symlink";
  }

  const rules = [
    ...createIgnoreRules(ignoredPaths, "gitignored"),
    ...createIgnoreRules(generatedPaths, "generated output"),
  ];
  // Every ancestor is judged the way traversal judges it: a rule that skips a folder skips everything below it.
  const segments = relativePath.split("/").filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    const prefix = segments.slice(0, index + 1).join("/");
    const isLast = index === segments.length - 1;
    const reason = ignoreReasonFor(segments[index], prefix, rules, !isLast);
    if (reason) {
      return `it is ${reason === "gitignored" ? "inside a folder the project's .gitignore excludes" : `in ${reason} content`}`;
    }
  }

  const stats = readStats(realFile);
  if (!isScannableFile(stats, path.basename(realFile), realFile)) {
    return "it is not a file the content scan reads";
  }
  return null;
}

/**
 * True when the Halal content scanner reads this `.json` file in full: it sits inside one of the bundled source
 * folders (not under node_modules or an output folder), is a real file reached without a symlink, and is small
 * enough to be scanned whole. The server-handler build uses this to decide whether a handler may import the file.
 */
export function isHalalScannedJsonFile(projectRoot: string, file: string): boolean {
  try {
    if (path.extname(file).toLowerCase() !== ".json") {
      return false;
    }
    const realRoot = realpathSync(projectRoot);
    const realFile = realpathSync(file);
    const relativePath = normalizeRelativePath(path.relative(realRoot, realFile));
    if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      return false;
    }
    const lexical = normalizeRelativePath(path.relative(path.resolve(projectRoot), path.resolve(file)));
    if (lexical !== relativePath || !isInsideSourceDir(relativePath)) {
      return false;
    }
    if (relativePath.split("/").some((segment) => ALWAYS_IGNORED_DIR_REASONS.has(segment))) {
      return false;
    }
    const stats = lstatSync(realFile);
    return stats.isFile() && !stats.isSymbolicLink() && stats.size <= MAX_FILE_BYTES;
  } catch {
    return false;
  }
}

function isInsideSourceDir(relativePath: string): boolean {
  const separator = relativePath.indexOf("/");
  const top = separator === -1 ? relativePath : relativePath.slice(0, separator);
  return SOURCE_DIRS.has(top);
}

function isScannableFile(stats: Stats, file: string, fullPath: string): boolean {
  // package-lock.json is huge and generated. Ignore-mechanism files name paths
  // that are deliberately left out, so their words must not count as content.
  if (!stats.isFile() || file === "package-lock.json" || file === ".gitignore" || file === ".gitattributes") {
    return false;
  }
  if (SCAN_EXTENSIONS.has(path.extname(file).toLowerCase())) {
    return true;
  }
  return !looksLikeBinaryFile(fullPath);
}

function looksLikeBinaryFile(file: string): boolean {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const buffer = Buffer.allocUnsafe(BINARY_SNIFF_BYTES);
    const bytesRead = readSync(descriptor, buffer, 0, BINARY_SNIFF_BYTES, 0);
    if (bytesRead === 0) {
      return false;
    }
    const head = buffer.subarray(0, bytesRead);
    for (const magic of BINARY_MAGIC_NUMBERS) {
      if (head.length >= magic.length && magic.every((byte, index) => head[index] === byte)) {
        return true;
      }
    }
    // Text carries almost no control characters beyond tab, line feeds and
    // form feed. A sample with many of them is binary even without a known
    // magic number.
    let suspicious = 0;
    for (const byte of head) {
      if (byte === 0x7f || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d)) {
        suspicious += 1;
      }
    }
    return suspicious / bytesRead > 0.1;
  } catch (error) {
    throw new Error(
      `[resux-halal-core] Cannot scan ${file}: the first bytes could not be read (${describeError(error)}). `
      + "Halal Core does not skip a file it cannot read.",
    );
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Nothing to do.
      }
    }
  }
}

function readFileRange(file: string, position: number, length: number): string | null {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const buffer = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const bytesRead = readSync(descriptor, buffer, filled, length - filled, position + filled);
      if (bytesRead === 0) {
        break;
      }
      filled += bytesRead;
    }
    return buffer.toString("utf8", 0, filled);
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Ignore close failures after an unreadable file.
      }
    }
  }
}

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ""
    || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function createIgnoreRules(ignoredPaths: Iterable<string>, reason: ScanSkipReason): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const rawEntry of ignoredPaths) {
    const trimmed = String(rawEntry || "").trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const negated = trimmed.startsWith("!");
    const rawPattern = negated ? trimmed.slice(1) : trimmed;
    const anchored = rawPattern.startsWith("/");
    const normalized = normalizeRelativePath(rawPattern);
    if (!normalized) {
      continue;
    }

    const unsupportedToken = UNSUPPORTED_GLOB_TOKENS.find((token) => normalized.includes(token));
    if (unsupportedToken) {
      console.warn(
        `[resux-halal-core] Ignore pattern "${rawEntry}" uses unsupported glob token "${unsupportedToken}" and will be matched literally.`,
      );
    }

    rules.push({
      pattern: normalized,
      negated,
      anchored,
      hasSlash: normalized.includes("/"),
      hasGlob: !unsupportedToken && (normalized.includes("*") || normalized.includes("?")),
      reason,
    });
  }
  return rules;
}

function normalizeRelativePath(value: string): string {
  let normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }

  let start = 0;
  while (start < normalized.length && normalized.charCodeAt(start) === 47) {
    start += 1;
  }
  let end = normalized.length;
  while (end > start && normalized.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return normalized.slice(start, end);
}

/** The last rule that matches, which is the one that decides: a later negated rule re-includes a path. */
function effectiveIgnoreRule(relativePath: string, rules: IgnoreRule[]): IgnoreRule | null {
  let matched: IgnoreRule | null = null;
  for (const rule of rules) {
    if (matchesIgnoreRule(relativePath, rule)) {
      matched = rule;
    }
  }
  return matched && !matched.negated ? matched : null;
}

function matchesIgnoreRule(relativePath: string, rule: IgnoreRule): boolean {
  const pathSegments = relativePath.split("/").filter(Boolean);
  if (!rule.hasGlob) {
    if (rule.anchored || rule.hasSlash) {
      return relativePath === rule.pattern || relativePath.startsWith(`${rule.pattern}/`);
    }
    return pathSegments.includes(rule.pattern);
  }

  if (!rule.hasSlash) {
    if (rule.anchored) {
      return pathSegments.length > 0 && matchGlobSegment(pathSegments[0], rule.pattern);
    }
    return pathSegments.some((segment) => matchGlobSegment(segment, rule.pattern));
  }

  const patternSegments = rule.pattern.split("/").filter(Boolean);
  for (let length = 1; length <= pathSegments.length; length += 1) {
    if (matchGlobSegments(pathSegments.slice(0, length), patternSegments)) {
      return true;
    }
  }
  return false;
}

function matchGlobSegments(pathSegments: string[], patternSegments: string[]): boolean {
  const memo = new Map<string, boolean>();
  const visit = (pathIndex: number, patternIndex: number): boolean => {
    const key = `${pathIndex}:${patternIndex}`;
    const cached = memo.get(key);
    if (cached !== undefined) {
      return cached;
    }

    let matched: boolean;
    if (patternIndex === patternSegments.length) {
      matched = pathIndex === pathSegments.length;
    } else if (patternSegments[patternIndex] === "**") {
      matched = visit(pathIndex, patternIndex + 1)
        || (pathIndex < pathSegments.length && visit(pathIndex + 1, patternIndex));
    } else {
      matched = pathIndex < pathSegments.length
        && matchGlobSegment(pathSegments[pathIndex], patternSegments[patternIndex])
        && visit(pathIndex + 1, patternIndex + 1);
    }

    memo.set(key, matched);
    return matched;
  };

  return visit(0, 0);
}

function matchGlobSegment(value: string, pattern: string): boolean {
  let valueIndex = 0;
  let patternIndex = 0;
  let starIndex = -1;
  let retryValueIndex = 0;

  while (valueIndex < value.length) {
    const token = pattern[patternIndex];
    if (token === "?" || token === value[valueIndex]) {
      valueIndex += 1;
      patternIndex += 1;
    } else if (token === "*") {
      starIndex = patternIndex;
      retryValueIndex = valueIndex;
      patternIndex += 1;
    } else if (starIndex >= 0) {
      patternIndex = starIndex + 1;
      retryValueIndex += 1;
      valueIndex = retryValueIndex;
    } else {
      return false;
    }
  }

  while (pattern[patternIndex] === "*") {
    patternIndex += 1;
  }
  return patternIndex === pattern.length;
}
