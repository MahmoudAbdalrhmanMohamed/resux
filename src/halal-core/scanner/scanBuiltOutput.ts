import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
//
// "No map" and "a map that cannot be used" are not the same answer, and the difference is load-bearing. With no map the
// project's own sources decide, which is the documented narrowing: the tree never reads node_modules, so a name only a
// dependency wrote is blanked. That is a decision somebody made and wrote down. A map that exists and is over a cap is
// not a decision - and falling back to the tree leg for it made the scan see LESS than a map inside the cap would have:
// the larger the map, the more dependency-written names were blanked, and a term inside one of them never reached the
// rules. A discarded record therefore leaves the bundle's identifiers alone and the text is scanned as it stands.
const MAX_INPUT_FILES = 400;
const MAX_INPUT_CHARACTERS = 32 * 1024 * 1024;
// The floor of four characters is tied to the rule set, not to stems or to the bundler: the shortest term any rule in
// the set matches is three characters (`sex`, `bet`, `win`, `xxx`, `pay`, `hot`, `cam`, `cvv`, `ssn`, `atm`, `oud`), so
// four is the smallest floor that keeps every three-letter name inside the scan. A name shorter than the floor is never
// blanked - the regex cannot match it, so it stays in the text and the rules still see it. Lowering the floor to three
// would start blanking three-letter names, which is the one direction this rule must not move on its own; if a term of
// two characters is ever added to the rule set, this number and the guarantee above have to be re-derived.
const IDENTIFIER_FLOOR = 3;
const IDENTIFIER = new RegExp(`[_$A-Za-z][A-Za-z0-9_$]{${IDENTIFIER_FLOOR},}`, "g");
// The same floor, anchored, for the one question the record cannot answer on its own: is this name one the record would
// have held at all? A name below the floor is never blanked, because a name the rule set could match has to stay in the
// text whether or not anybody wrote it.
const IDENTIFIER_NAME = new RegExp(`^[_$A-Za-z][A-Za-z0-9_$]{${IDENTIFIER_FLOOR},}$`);

/**
 * What the source map beside a bundle says about the names its inputs carry.
 *
 * `absent` is the documented case - there is no map, so the project's own sources decide. `unusable` is a record that
 * exists and cannot be read to the end: a cap, a map that is not JSON, an input it names that cannot be read. Those two
 * used to be one value, which is what let a discarded map narrow the scan.
 */
type BundleInputRecord =
  | { kind: "names"; names: Set<string> }
  | { kind: "absent" }
  | { kind: "unusable"; reason: string };

function readBundleInputNames(mapFile: string): BundleInputRecord {
  let raw: string;
  try {
    raw = readFileSync(mapFile, "utf8");
  } catch (error) {
    // A map that is not there is the documented case. A map that is there and cannot be read is a record somebody
    // wrote and this pass could not use, which is not the same answer.
    return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
      ? { kind: "absent" }
      : { kind: "unusable", reason: "the map could not be read" };
  }
  let parsed: { sources?: unknown };
  try {
    parsed = JSON.parse(raw) as { sources?: unknown };
  } catch {
    return { kind: "unusable", reason: "the map is not valid JSON" };
  }
  const sources = Array.isArray(parsed.sources) ? parsed.sources : null;
  // A map with no sources says nothing about what the bundle was built from. Nitro writes exactly this stub beside the
  // chunks/raw/*.mjs stubs, which is where the app's own compiled code lives, so this is the ordinary shape rather than
  // a broken record: it is the "no map" answer, and the project's own sources decide, as they always have here.
  if (!sources || sources.length === 0) {
    return { kind: "absent" };
  }
  if (sources.length > MAX_INPUT_FILES) {
    return { kind: "unusable", reason: `the map names ${sources.length} inputs, over the ${MAX_INPUT_FILES}-input cap` };
  }
  const names = new Set<string>();
  let characters = 0;
  for (const source of sources) {
    if (typeof source !== "string" || source.length === 0) {
      return { kind: "unusable", reason: "the map names an input that is not a path" };
    }
    const file = path.isAbsolute(source) ? source : path.resolve(path.dirname(mapFile), source);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      return { kind: "unusable", reason: "an input the map names could not be read" };
    }
    characters += text.length;
    if (characters > MAX_INPUT_CHARACTERS) {
      return { kind: "unusable", reason: `the map's inputs carry more than ${MAX_INPUT_CHARACTERS} characters` };
    }
    for (const match of text.matchAll(IDENTIFIER)) {
      names.add(match[0]);
    }
  }
  return { kind: "names", names };
}

/**
 * Directories the identifier walk does not enter, each with the reason it is not the record of what someone wrote. The
 * list is printed with every build scan, so a reader can see which directories were not read instead of trusting that
 * leaving them out did not matter. A directory whose only copy of a name is one of these is not a name the project
 * wrote: the bundle's own map covers the modules a bundle was actually built from, which is where a dependency's code
 * is accounted for.
 */
const IDENTIFIER_WALK_SKIPS = new Map<string, string>([
  ["node_modules", "installed packages, not project sources"],
  [".output", "the build output being scanned"],
  [".git", "version control history"],
  [".resux", "framework cache"],
  [".nitro", "build cache"],
  ["dist", "build output"],
  ["build", "build output"],
  ["coverage", "test coverage output"],
  [".vercel", "deployment output"],
  [".netlify", "deployment output"],
]);

// Files that hold code someone wrote. JSON is deliberately absent: a JSON file carries strings, never an identifier, so
// reading one adds nothing to the record while making a project whose only files are JSON look like a project that was
// read - which would let the tree leg blank names on the strength of a package.json.
const APP_SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue",
]);
// A backstop against a walk that runs away - a symlinked tree, a committed cache directory - not a limit on how big a
// project may be. The numbers come from measurement rather than from taste: this repository is 816 source files and
// 5.5 MiB, a large monorepo is tens of thousands of files and a few hundred MiB, and both clear these with room. The
// measured rate is 5001 files read in 58 ms, so the worst case here is about a second of reading on a build that spends
// far longer in the bundler, and 256 MiB is under a second more. A walk that hits either cap is discarded and named in
// the report; it never changes a verdict, because a file count is not evidence about anybody's content.
const MAX_APP_SOURCE_FILES = 50_000;
const MAX_APP_SOURCE_CHARACTERS = 256 * 1024 * 1024;

/** The walk's backstop. A caller may pass a smaller one; production callers pass nothing and get the numbers above. */
export interface IdentifierWalkLimits {
  files: number;
  characters: number;
}

const DEFAULT_WALK_LIMITS: IdentifierWalkLimits = {
  files: MAX_APP_SOURCE_FILES,
  characters: MAX_APP_SOURCE_CHARACTERS,
};

/** One directory the identifier walk did not enter, and why it is not a record of what someone wrote. */
export interface IdentifierWalkSkip {
  /** Path relative to the project root, with forward slashes. */
  path: string;
  reason: string;
}

/**
 * What the identifier walk did, so the scan can say it instead of leaving it to be assumed: how many project sources it
 * read, which directories it did not enter and why, and what stopped it short when something did.
 */
export interface IdentifierWalk {
  /** Project sources read. */
  files: number;
  /** Directories not entered, each with its reason. */
  skipped: IdentifierWalkSkip[];
  /** Project sources the walk found and could not read. Each one is a finding, never a clean assumption. */
  unread: string[];
  /** The cap that stopped the walk before it read the whole project, or null when it read all of it. */
  stoppedBy: string | null;
  /** False when the walk could not run at all, so the map alone decides, exactly as it did before this leg existed. */
  ran: boolean;
}

export interface AppSourceIdentifiers {
  /**
   * Every identifier any project source contains, or null when the walk could not read the whole project. A partial
   * record is not used at all: a name missing from it would be blanked, which would excuse a hit rather than flag one.
   */
  names: Set<string> | null;
  walk: IdentifierWalk;
}

const emptyWalk = (): IdentifierWalk => ({ files: 0, skipped: [], unread: [], stoppedBy: null, ran: false });

/**
 * Reads the identifiers out of the project itself - pages, components, server, plugins, utils, config files - because
 * the map beside a bundle is not the record of what a person wrote. Nitro fills `sources` for index.mjs and leaves it
 * empty for the chunks/raw/*.mjs stubs, and the app's own compiled code lives in those stubs. So the tree is the record
 * and the map becomes a second opinion. Anything the walk cannot read makes the whole record unusable and is named,
 * which leaves the map leg deciding on its own rather than a partial tree silently blanking names it never saw.
 */
export function readAppSourceIdentifiers(
  appRoot: string,
  limits: IdentifierWalkLimits = DEFAULT_WALK_LIMITS,
): AppSourceIdentifiers {
  const names = new Set<string>();
  const walk = emptyWalk();
  walk.ran = true;
  let characters = 0;
  const walkDirectory = (directory: string): void => {
    if (walk.stoppedBy !== null) {
      return;
    }
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      walk.unread.push(path.relative(appRoot, directory).split(path.sep).join("/") || ".");
      return;
    }
    for (const entry of entries) {
      if (walk.stoppedBy !== null) {
        return;
      }
      const entryPath = path.join(directory, entry.name);
      const relative = path.relative(appRoot, entryPath).split(path.sep).join("/");
      if (entry.isDirectory()) {
        const reason = IDENTIFIER_WALK_SKIPS.get(entry.name);
        if (reason) {
          walk.skipped.push({ path: relative, reason });
          continue;
        }
        walkDirectory(entryPath);
        continue;
      }
      if (!entry.isFile() || !APP_SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      if (walk.files + 1 > limits.files) {
        walk.stoppedBy = `${limits.files}-file cap`;
        return;
      }
      let text: string;
      try {
        text = readFileSync(entryPath, "utf8");
      } catch {
        walk.unread.push(relative);
        continue;
      }
      walk.files += 1;
      characters += text.length;
      if (characters > limits.characters) {
        walk.stoppedBy = `${limits.characters}-character cap`;
        return;
      }
      for (const match of text.matchAll(IDENTIFIER)) {
        names.add(match[0]);
      }
    }
  };
  try {
    walkDirectory(appRoot);
  } catch {
    walk.ran = false;
    return { names: null, walk };
  }
  // A record that read nothing is not evidence that nobody wrote anything: a project whose sources all sit in a skipped
  // directory, or one with no sources at all, leaves the map leg deciding on its own, exactly as it did before this leg
  // existed. That keeps a build quieter only where there is a real project to read, which is the only place the fix
  // claims anything.
  const complete = walk.unread.length === 0 && walk.stoppedBy === null && walk.files > 0;
  return { names: complete ? names : null, walk };
}

/** The identifier walk, in the one line the build prints, so what it did not read is named rather than assumed. */
export function formatIdentifierWalk(walk: IdentifierWalk): string {
  const sources = `${walk.files} project source${walk.files === 1 ? "" : "s"}`;
  const parts = [walk.ran ? `read ${sources}` : "did not run"];
  if (walk.skipped.length > 0) {
    parts.push(`not walked: ${walk.skipped.map((entry) => `${entry.path} (${entry.reason})`).join(", ")}`);
  }
  if (walk.stoppedBy !== null) {
    parts.push(`stopped at the ${walk.stoppedBy}`);
  }
  if (walk.unread.length > 0) {
    parts.push(`could not read: ${walk.unread.join(", ")}`);
  }
  return `[resux-halal-core] Built-output identifier record: ${parts.join("; ")}.`;
}

/**
 * Blanks the identifiers a bundle's own inputs never name: those are the minifier's, not text anyone wrote. Reads the
 * text with the TypeScript parser, so only names are considered - a string literal is never a name, however much it
 * looks like one, and the word inside it stays in the scan.
 */
export function withoutMangledIdentifiers(
  text: string,
  appNames: Set<string> | null,
  inputNames: Set<string> | null,
): string {
  // Both legs, and a name either one knows is kept: the tree says what the project wrote, the map says what the bundle
  // was built from, and a name only one of them records was still written by somebody. Blanking needs both to be silent,
  // which is what keeps this rule quiet rather than loud.
  if (appNames === null && inputNames === null) {
    return text;
  }
  const written = (name: string): boolean => appNames?.has(name) === true || inputNames?.has(name) === true;
  const source = ts.createSourceFile("bundle.js", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const spans: Array<[number, number]> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      if (!written(node.text) && IDENTIFIER_NAME.test(node.text)) {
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
  /**
   * Where this build put its artefact, and whether the pass could read it. A pass that could not run is not a pass
   * that found nothing: the caller reports this instead of a clean verdict.
   */
  artefact: { root: string | null; reason: string };
  /** Output the project owns, plus any file whose origin is not recorded. Every keyword rule runs on these. */
  appTexts: ScanResult[];
  /** Chunks the bundler built only from installed packages. The keyword rules do not run on these. */
  dependencyTexts: ScanResult[];
  /** Files the analyzers could read but not analyze. Never clean: each one is a review finding naming the file. */
  analyzerFindings: DynamicConstructFinding[];
  /** Paths or spans excluded by policy, not examined and found clean. */
  scanSkips: ScanSkip[];
  /** What the identifier walk read, skipped and could not read, so the build can print it. */
  identifierWalk: IdentifierWalk;
}

const DEPENDENCY_CHUNKS_MANIFEST = path.join("manifest", "dependency-chunks.json");

// The client build records which chunks it made only from installed packages, with the SHA-256 of each chunk's
// bytes (`<outDir>/manifest/dependency-chunks.json`). The origin is the bundler's own module list for the chunk.
// A file is treated as dependency code only when it sits at the recorded chunk path in the shipped client folder
// AND its bytes still hash to the recorded value, so an edited, swapped or unrecorded file is scanned in full.
/**
 * The path from the `__resux/` segment on. The directory above that segment belongs to the deploy target - `public/`
 * for a public-folder build, `.vercel/output/static/` for vercel, `dist/` for netlify - so the recorded chunk path and
 * the scanned path can only be compared from `__resux/` down. Keying on `.output/public/__resux/` exempted nothing on a
 * provider build, and every chunk the bundler made from installed packages was reviewed as project code.
 */
function resuxRelativePath(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("__resux/");
  return index === -1 ? null : normalized.slice(index);
}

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
        known.set(`__resux/${fileName.replace(/\\/g, "/")}`, entry.sha256);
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
/**
 * The prerendered payload is JSON inside the HTML. Parsing it recovers the text the browser will show where the file
 * does not say it plainly: the framework escapes `&`, `<` and `>` for the HTML context (escapeJsonForHtml over
 * JSON.stringify), so those come back as the characters they stand for, and anything a project escaped itself - a
 * `\u` sequence in its own data, for instance - comes back decoded too.
 *
 * Values are taken one per line and never glued together, so a rule cannot match a word the page did not write. The
 * order is the payload's own: array elements and ordinary keys keep their order, while integer-like keys come first
 * because that is the order JavaScript enumerates an object's keys in. Every line is judged, but the window a rule reads
 * spans lines, so the order decides which values sit next to each other in that window - and so it can decide a verdict.
 */
export function decodedPayloadTexts(html: string): string[] {
  const texts: string[] = [];
  for (const match of html.matchAll(/<script[^>]*\bid="__rx_payload"[^>]*>([\s\S]*?)<\/script>/g)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1] ?? "");
    } catch {
      continue;
    }
    const walk = (value: unknown): void => {
      if (typeof value === "string") {
        texts.push(value);
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      if (value && typeof value === "object") {
        for (const item of Object.values(value as Record<string, unknown>)) walk(item);
      }
    };
    walk(parsed);
  }
  return texts;
}

/**
 * Where each deploy target writes its artefact. The target decides, and it is not always `.output`: a node or static
 * build writes `.output`, a vercel build `.vercel/output`, and a netlify build its publish directory `dist`.
 */
const ARTEFACT_DIR_BY_TARGET = new Map<string, string>([
  ["vercel", path.join(".vercel", "output")],
  ["netlify", "dist"],
  ["node", ".output"],
  ["cloudflare", ".output"],
  ["static", ".output"],
]);

/** The directories probed when the target's own one is absent, or when the caller has no target to give. */
const ARTEFACT_CANDIDATES = [".output", path.join(".vercel", "output"), "dist"] as const;

function isDirectory(candidate: string): boolean {
  return existsSync(candidate) && statSync(candidate).isDirectory();
}

/**
 * Where this build put its artefact. The deploy target decides it. Probing by existence is the fallback for a target
 * whose own directory is absent, and that fallback is recorded: taking a directory that belongs to a different target
 * because it happens to be there is how the artefact that ships goes unread, and a pass that read the wrong directory
 * must never look like a pass that read the right one.
 */
/**
 * Why the pass read a directory the target does not write to, or "" when the target's own directory answered. A target
 * that was resolved and whose own directory is missing is the case worth recording: the report says which target and
 * which directory. A target this build has no directory for is recorded the same way, so the next value added to
 * ResuxDeployTarget cannot inherit a silent probe: it lands here, and the record names it.
 */
function fallbackReason(target: string | undefined, own: string | undefined, settled: string): string {
  if (target === undefined) {
    return "";
  }
  if (own === undefined) {
    return `no artefact directory is known for the deploy target "${target}", so the pass read ${settled}`;
  }
  return `the ${target} build writes ${own}, which is absent, so the pass read ${settled}`;
}

export function resolveArtefactRoot(appRoot: string, target?: string): { root: string | null; reason: string; fallback: boolean } {
  const own = target === undefined ? undefined : ARTEFACT_DIR_BY_TARGET.get(target);
  const ownAbsolute = own === undefined ? null : path.resolve(appRoot, own);
  if (ownAbsolute !== null && isDirectory(ownAbsolute)) {
    return { root: ownAbsolute, reason: "", fallback: false };
  }
  const tried: string[] = [];
  for (const candidate of ARTEFACT_CANDIDATES) {
    const absolute = path.resolve(appRoot, candidate);
    if (tried.includes(absolute) || absolute === ownAbsolute) {
      continue;
    }
    tried.push(absolute);
    if (!isDirectory(absolute)) {
      continue;
    }
    const settled = path.relative(appRoot, absolute) || ".";
    return {
      root: absolute,
      reason: fallbackReason(target, own, settled),
      fallback: target !== undefined,
    };
  }
  const looked = [...(ownAbsolute === null ? [] : [ownAbsolute]), ...tried]
    .map((entry) => path.relative(appRoot, entry) || ".")
    .join(", ");
  return {
    root: null,
    reason: target === undefined
      ? `no artefact directory for this build (looked for ${looked})`
      : `no artefact directory for this ${target} build (looked for ${looked})`,
    fallback: false,
  };
}

export function scanBuiltOutputParts(
  appRoot: string,
  outDir?: string,
  identifierWalkLimits?: IdentifierWalkLimits,
  target?: string,
): BuiltOutputScan {
  // A build with no artefact to read is reported as a pass that did not run, never as a pass that found nothing.
  const artefact = resolveArtefactRoot(appRoot, target);
  if (artefact.root === null) {
    const scanSkips: ScanSkip[] = [{ path: ".", reason: `built-output pass did not run: ${artefact.reason}` }];
    return { artefact, appTexts: [], dependencyTexts: [], analyzerFindings: [], scanSkips, identifierWalk: emptyWalk() };
  }
  const dependencyChunks = readDependencyChunks(outDir);
  const dependencyTexts: ScanResult[] = [];
  const scanSkips: ScanSkip[] = [];
  // A fallback root is named in the record that reaches the console and the signed report: "allowed" from a directory
  // the target does not write to is not the same claim as "allowed" from the artefact this build shipped.
  if (artefact.fallback) {
    scanSkips.push({ path: ".", reason: `built-output pass read a fallback root: ${artefact.reason}` });
  }
  // The construct check stays off in this pass: only the analyzer failures are collected.
  const analyzerFindings: DynamicConstructFinding[] = [];
  const appSources = readAppSourceIdentifiers(appRoot, identifierWalkLimits);
  // A project source the walk could not read leaves names unknown, and an unknown name is one that would be blanked.
  // Naming the file is what keeps that from being a silent clean verdict; the record is unusable, so the map leg decides.
  for (const unread of appSources.walk.unread) {
    analyzerFindings.push({
      file: unread,
      construct: "a project source the identifier walk could not read, so the names written in it are not known here",
      snippet: "",
    });
  }
  // A walk stopped at its cap is incomplete in exactly the way an unread file is, and the same answer applies: the record
  // is discarded and the map decides alone. It is not a finding, because nothing was excused - a discarded record blanks
  // nothing the map would not have blanked anyway - and because a file count on its own must never gate a build. The
  // signed report names the cap in its exclusions, so a reader can see the record was short rather than assume it was
  // whole; the console line printed with the build says the same thing.
  if (appSources.walk.stoppedBy !== null) {
    scanSkips.push({ path: ".", reason: `identifier record not used: stopped at the ${appSources.walk.stoppedBy}` });
  }
  if (!appSources.walk.ran) {
    scanSkips.push({ path: ".", reason: "identifier record not used: the project walk could not run" });
  }
  const inputNamesByFile = new Map<string, BundleInputRecord>();
  const bundleInputNames = (file: string): BundleInputRecord => {
    const mapFile = `${file}.map`;
    const known = inputNamesByFile.get(mapFile);
    if (known) {
      return known;
    }
    const record = readBundleInputNames(mapFile);
    inputNamesByFile.set(mapFile, record);
    return record;
  };
  const all = scanContentFiles(
    artefact.root,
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
      const resuxPath = resuxRelativePath(relativePath);
      const recorded = resuxPath === null ? undefined : dependencyChunks.get(resuxPath);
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
      const inputs = bundleInputNames(file);
      if (inputs.kind === "unusable") {
        // The map leg is what keeps a name a dependency wrote inside the scan, so a map this pass could not use leaves
        // the bundle's identifiers alone instead of handing the decision to the tree leg alone. Blanking nothing is the
        // strict side: the text is scanned as it stands, and the exclusion that did not happen is named.
        scanSkips.push({ path: relativePath, reason: `source map not used: ${inputs.reason}` });
        return projectText;
      }
      const scannedText = withoutMangledIdentifiers(projectText, appSources.names, inputs.kind === "names" ? inputs.names : null);
      if (scannedText !== projectText) scanSkips.push({ path: relativePath, reason: "minifier-generated identifiers" });
      // A prerendered page carries the payload the browser will read. Its values are judged too, decoded and in
      // document order, so text hidden behind JSON escapes is scanned and nothing is invented by joining values.
      const payloadTexts = relativePath.endsWith(".html") ? decodedPayloadTexts(text) : [];
      return payloadTexts.length > 0 ? `${scannedText}\n${payloadTexts.join("\n")}` : scannedText;
    },
    analyzerFindings,
    { skips: scanSkips },
  );
  // The framework's own client runtime is generated code the project did not write: an unfoldable join in it cannot be
  // answered by a review of the project's content, and the user has no way to fix it. The keyword rules already leave
  // out the framework's own literals; the construct analyzer has to leave out its files, or every app ships a review
  // requirement nobody can satisfy.
  const appFindings = withoutFrameworkGeneratedFindings(analyzerFindings);
  return { artefact, appTexts: all, dependencyTexts, analyzerFindings: appFindings, scanSkips, identifierWalk: appSources.walk };
}

export function scanBuiltOutput(appRoot: string, outDir?: string, target?: string): ScanResult[] {
  return scanBuiltOutputParts(appRoot, outDir, undefined, target).appTexts;
}

/**
 * Policy clone for evaluating built-output hits: every block-by-default category
 * becomes review, because bundled dependency code can trip keyword rules without
 * the project doing anything wrong. Explicit category actions in the project
 * policy are preserved.
 * @internal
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
