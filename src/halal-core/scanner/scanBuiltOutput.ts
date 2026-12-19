import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { scanContentFiles, type ScanResult, type ScanSkip } from "./scanContent.js";
import type { DynamicConstructFinding } from "./dynamicConstructs.js";
import type { ResuxHalalPolicy } from "../config.js";
import { withoutFrameworkOwnLiterals } from "./frameworkOwnLines.js";
import { isFrameworkGeneratedAsset } from "./frameworkAssets.js";

// Categories whose default action is "block" in source scans. Built output bundles
// library code the project does not control, and minified bundles can contain
// dictionary words (locale data, test fixtures), so output hits are always
// review-required, never an automatic block. An explicit category action in the
// project policy still wins over this downgrade.
const BUILT_OUTPUT_BLOCK_DEFAULT_CATEGORIES = [
  "ribaFinance",
  "gambling",
  "adultContent",
  "alcohol",
  "drugs",
  "security",
  "illegal_criminal",
  "cyber_abuse",
  "sexual_harm",
  "haram_business",
] as const;

// Nitro writes every bundled asset into the server file with a content-hash ETag: the file size in hex, a dash
// and the 27-character base64 SHA-1 of the file (`"etag":"\"790-njNj...\"","mtime":"..."`). The hash is a machine
// value, not text anyone wrote, and it changes whenever the asset changes. Any four letters appear in some hash
// now and then (about 2 in 100,000 per ETag for a four-letter term, case ignored), so a clean build could fail on
// one. Only this exact shape is blanked: hex size, dash, 27 base64 characters, then the mtime field Nitro writes
// right after it. Text that does not have that whole shape is scanned as before.
const ASSET_ETAG = /"etag":[ \t]*"\\"[0-9a-f]{1,12}-[A-Za-z0-9+/]{27}\\"",\s*"mtime":/g;

export function withoutAssetEtags(text: string): string {
  return text.includes('"etag"') ? text.replace(ASSET_ETAG, '"etag":"[etag]","mtime":') : text;
}

// The bundler names each chunk after a content hash and Nitro writes compressed copies beside it: `m68.CSAM-KMr.mjs`,
// `m68.CSAM-KMr.mjs.br`, `m68.CSAM-KMr.mjs.gz`. The hash is a machine value: nobody typed it, it changes whenever the
// chunk changes, and any four letters turn up in one now and then. This is the same case as the asset ETag above, so
// the same reasoning applies. Only the hash segment of a generated name is blanked, in place and at the same length so
// every reported offset stays where it was. A name the project chose, and every other byte of the file, is scanned as
// before.
const GENERATED_CHUNK_NAME = /\b(m\d+\.)([A-Za-z0-9_-]{8})(\.(?:mjs|cjs|js))((?:\.(?:br|gz))?)\b/g;

// Client chunks and stylesheets the bundler named after their hash: `entry.Bx7kLp2q.js`, `main.C3f9Qa1z.css`. The
// hash segment has to carry a digit, which keeps a hand-written name such as `app.sections.js` out of it. Only script
// and style names take this shape, so a data file the project ships keeps its own name.
const GENERATED_ASSET_NAME = /\b([A-Za-z0-9_$-]{1,64}\.)(?=[A-Za-z0-9_-]*\d)([A-Za-z0-9_-]{8})(\.(?:mjs|cjs|js|css))((?:\.(?:br|gz))?)\b/g;

// The server bundle carries the build id Nitro generated for this build: `"buildId":"a1b2c3d4"`.
const BUILD_ID = /("buildId"[ \t]*:[ \t]*")([A-Za-z0-9_-]{4,})(")/g;

const blankHash = (hash: string) => "x".repeat(hash.length);

/**
 * A generated hash segment carries mixed case, because it is base64 of a content digest. A name someone typed - a word,
 * or a word with digits after it - does not, and blanking it would take a real name out of the scan: `m68.casino99.mjs`
 * is a name, not a hash, and the word inside it has to be read. A lowercase-only segment is therefore scanned, which is
 * the fail-closed side of the same rule.
 */
const looksGenerated = (segment: string) => /[A-Z]/.test(segment) && /[a-z]/.test(segment);

/** Blanks the generated part of names the bundler made, so a hash cannot fail a clean build on letters nobody wrote. */
export function withoutGeneratedNames(text: string): string {
  let out = text;
  if (out.includes(".js") || out.includes(".mjs") || out.includes(".css")) {
    out = out
      .replace(GENERATED_CHUNK_NAME, (_match, pre: string, hash: string, ext: string, enc: string) => pre + (looksGenerated(hash) ? blankHash(hash) : hash) + ext + enc)
      .replace(GENERATED_ASSET_NAME, (_match, pre: string, hash: string, ext: string, enc: string) => pre + (looksGenerated(hash) ? blankHash(hash) : hash) + ext + enc);
  }
  if (out.includes('"buildId"')) {
    out = out.replace(BUILD_ID, (_match, pre: string, id: string, post: string) => pre + blankHash(id) + post);
  }
  return out;
}

// A minifier renames identifiers, and the names it invents are base64 of a content digest: any four letters turn up in
// one now and then, so a clean build can fail on letters nobody wrote. The build already records what it built each
// bundle from - the source map Nitro writes beside it lists every input module - so the distinction is checkable: a name
// a person wrote occurs in one of those modules, and a name the minifier invented occurs in none of them. Only
// identifiers that occur in no input are blanked, in place and at the same length so every reported offset stays where
// it was. Anything the inputs cannot settle - no map, an unreadable map, a source that does not resolve, a list too
// large to read - is left alone and scanned as before, which is the fail-closed side of the same rule.
const MAX_INPUT_FILES = 400;
const MAX_INPUT_CHARACTERS = 32 * 1024 * 1024;
const IDENTIFIER = /[_$A-Za-z][A-Za-z0-9_$]{3,}/g;

/** The identifier names a bundle was built from, or null when its inputs cannot be read. */
function readBundleInputNames(mapFile: string): Set<string> | null {
  let parsed: { sources?: unknown };
  try {
    parsed = JSON.parse(readFileSync(mapFile, "utf8")) as { sources?: unknown };
  } catch {
    return null;
  }
  const sources = Array.isArray(parsed.sources) ? parsed.sources : null;
  if (!sources || sources.length === 0 || sources.length > MAX_INPUT_FILES) {
    return null;
  }
  const names = new Set<string>();
  let characters = 0;
  for (const source of sources) {
    if (typeof source !== "string" || source.length === 0) {
      return null;
    }
    const file = path.isAbsolute(source) ? source : path.resolve(path.dirname(mapFile), source);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return null;
    }
    characters += text.length;
    if (characters > MAX_INPUT_CHARACTERS) {
      return null;
    }
    for (const match of text.matchAll(IDENTIFIER)) {
      names.add(match[0]);
    }
  }
  return names;
}

/**
 * Blanks the identifiers a bundle's own inputs never name: those are the minifier's, not text anyone wrote. Reads the
 * text with the TypeScript parser, so only names are considered - a string literal is never a name, however much it
 * looks like one, and the word inside it stays in the scan.
 */
export function withoutMangledIdentifiers(text: string, inputNames: Set<string> | null): string {
  if (inputNames === null) {
    return text;
  }
  const source = ts.createSourceFile("bundle.js", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const spans: Array<[number, number]> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      if (!inputNames.has(node.text)) {
        spans.push([node.getStart(source), node.end]);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (spans.length === 0) {
    return text;
  }
  let out = "";
  let at = 0;
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    if (start < at) {
      continue;
    }
    out += text.slice(at, start) + "_".repeat(end - start);
    at = end;
  }
  return out + text.slice(at);
}

/** Drops findings the framework's own generated files produced: they are not app code, and no review can answer them. */
export function withoutFrameworkGeneratedFindings<T extends { file: string }>(findings: readonly T[]): T[] {
  return findings.filter((finding) => !isFrameworkGeneratedAsset(finding.file));
}

export interface BuiltOutputScan {
  /** Output the project owns, plus any file whose origin is not recorded. Every keyword rule runs on these. */
  appTexts: ScanResult[];
  /** Chunks the bundler built only from installed packages. The keyword rules do not run on these. */
  dependencyTexts: ScanResult[];
  /** Files the analyzers could read but not analyze. Never clean: each one is a review finding naming the file. */
  analyzerFindings: DynamicConstructFinding[];
  /** Paths or spans excluded by policy, not examined and found clean. */
  scanSkips: ScanSkip[];
}

const DEPENDENCY_CHUNKS_MANIFEST = path.join("manifest", "dependency-chunks.json");

// The client build records which chunks it made only from installed packages, with the SHA-256 of each chunk's
// bytes (`<outDir>/manifest/dependency-chunks.json`). The origin is the bundler's own module list for the chunk.
// A file is treated as dependency code only when it sits at the recorded chunk path in the shipped client folder
// AND its bytes still hash to the recorded value, so an edited, swapped or unrecorded file is scanned in full.
function readDependencyChunks(outDir: string | undefined): Map<string, string> {
  const known = new Map<string, string>();
  if (!outDir) {
    return known;
  }
  const file = path.join(outDir, DEPENDENCY_CHUNKS_MANIFEST);
  if (!existsSync(file)) {
    return known;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { version?: number; chunks?: Record<string, { sha256?: unknown }> };
    if (parsed.version !== 1 || !parsed.chunks || typeof parsed.chunks !== "object") {
      return known;
    }
    for (const [fileName, entry] of Object.entries(parsed.chunks)) {
      if (typeof entry?.sha256 === "string" && /^[0-9a-f]{64}$/.test(entry.sha256) && !fileName.includes("..") && !path.isAbsolute(fileName)) {
        known.set(`.output/public/__resux/${fileName.replace(/\\/g, "/")}`, entry.sha256);
      }
    }
  } catch {
    // An unreadable record exempts nothing.
  }
  return known;
}

/**
 * Scans the final built output (`.output`, client and server chunks). This is the
 * catch-all pass: it sees exactly what ships, including the used part of
 * node_modules, which the source scan deliberately skips. Returns the same
 * ScanResult shape as the source scan; the file labels start with `.output/`.
 *
 * A serverless target bundles the framework itself, including its own Halal rule
 * dictionaries, into the server file, minified. Literals that sit in a run identical to
 * a run of literals in Resux's own published code are left out so the framework does
 * not fail its own scan. Everything else is scanned, so project code and every other
 * dependency still count, and so does a dictionary entry that was changed or added.
 *
 * Client chunks that the bundler built only from installed packages (for example a whole
 * syntax-highlighter language bundle) are returned apart in `dependencyTexts`: their words are
 * the library's vocabulary, not text the project wrote. A chunk that holds even one module the
 * project wrote stays in `appTexts`.
 */
export function scanBuiltOutputParts(appRoot: string, outDir?: string): BuiltOutputScan {
  // A project that has not been built has no output to scan, which is not a failure: the source scan already ran.
  if (!existsSync(path.join(appRoot, ".output"))) {
    return { appTexts: [], dependencyTexts: [], analyzerFindings: [], scanSkips: [] };
  }
  const dependencyChunks = readDependencyChunks(outDir);
  const dependencyTexts: ScanResult[] = [];
  const scanSkips: ScanSkip[] = [];
  // The construct check stays off in this pass: only the analyzer failures are collected.
  const analyzerFindings: DynamicConstructFinding[] = [];
  const inputNamesByFile = new Map<string, Set<string> | null>();
  const bundleInputNames = (file: string): Set<string> | null => {
    const mapFile = `${file}.map`;
    if (!inputNamesByFile.has(mapFile)) {
      inputNamesByFile.set(mapFile, readBundleInputNames(mapFile));
    }
    return inputNamesByFile.get(mapFile) ?? null;
  };
  const all = scanContentFiles(
    path.join(appRoot, ".output"),
    appRoot,
    new Set(),
    undefined,
    undefined,
    undefined,
    // Source maps are debugging copies of sources, not code that runs; they repeat every bundled file's source.
    (text, relativePath) => {
      if (relativePath.endsWith(".map")) {
        scanSkips.push({ path: relativePath, reason: "source map" });
        return null;
      }
      const recorded = dependencyChunks.get(relativePath.replace(/\\/g, "/"));
      if (recorded !== undefined && createHash("sha256").update(text).digest("hex") === recorded) {
        // Kept apart, not dropped: the caller still checks it for domains.
        dependencyTexts.push({ file: relativePath, text });
        scanSkips.push({ path: relativePath, reason: "dependency-only chunk (domains checked)" });
        return null;
      }
      const file = path.join(appRoot, relativePath);
      const identifiers = withoutGeneratedNames(withoutAssetEtags(text));
      if (identifiers !== text) scanSkips.push({ path: relativePath, reason: "generated hash or build ID" });
      const projectText = withoutFrameworkOwnLiterals(identifiers);
      if (projectText !== identifiers) scanSkips.push({ path: relativePath, reason: "framework-owned literals" });
      const scannedText = withoutMangledIdentifiers(projectText, bundleInputNames(file));
      if (scannedText !== projectText) scanSkips.push({ path: relativePath, reason: "minifier-generated identifiers" });
      return scannedText;
    },
    analyzerFindings,
    { skips: scanSkips },
  );
  // The framework's own client runtime is generated code the project did not write: an unfoldable join in it cannot be
  // answered by a review of the project's content, and the user has no way to fix it. The keyword rules already leave
  // out the framework's own literals; the construct analyzer has to leave out its files, or every app ships a review
  // requirement nobody can satisfy.
  const appFindings = withoutFrameworkGeneratedFindings(analyzerFindings);
  return { appTexts: all, dependencyTexts, analyzerFindings: appFindings, scanSkips };
}

export function scanBuiltOutput(appRoot: string, outDir?: string): ScanResult[] {
  return scanBuiltOutputParts(appRoot, outDir).appTexts;
}

/**
 * Policy clone for evaluating built-output hits: every block-by-default category
 * becomes review, because bundled dependency code can trip keyword rules without
 * the project doing anything wrong. Explicit category actions in the project
 * policy are preserved.
 */
export function withBuiltOutputReviewPolicy(policy: ResuxHalalPolicy): ResuxHalalPolicy {
  const categories: Record<string, "review"> = {};
  for (const key of BUILT_OUTPUT_BLOCK_DEFAULT_CATEGORIES) {
    categories[key] = "review";
  }
  return {
    ...policy,
    halalAI: {
      ...policy.halalAI,
      categories: {
        ...categories,
        ...policy.halalAI?.categories,
      },
    },
  };
}
