import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Literals are compared in runs of this many, so a lone word in project code never matches.
const RUN_LENGTH = 3;
const LONG_LITERAL_LENGTH = 40;
const HASH_LENGTH = 16;
export const FRAMEWORK_RUNS_MANIFEST = "framework-runs.json";
// Version 2 carries a fingerprint of the files it was recorded from; a version 1 manifest cannot be checked.
export const MANIFEST_VERSION = 2;
const MAX_FRAMEWORK_FILE_BYTES = 8_000_000;

let cachedRuns: Set<string> | null = null;
let cachedManifestPath: string | null = null;

type TokenKind = "literal" | "name" | "comment";

interface LiteralToken {
  start: number;
  end: number;
  key: string;
  kind: TokenKind;
}

// Reads the literals out of JavaScript with the TypeScript parser, so regex-versus-division and template
// nesting are decided by the grammar. Bundlers minify code but keep the text inside literals and the names of
// object keys and properties, so the same literals read the same from the framework's own files and from a
// minified bundle. Comments are never tokens. Text that does not parse cleanly still yields the tokens found.
// A bundler adds a numeric suffix (`name$1`, `name2`) to keep merged module names apart.
function stripBundlerSuffix(name: string): string {
  let end = name.length;
  while (end > 0 && name.charCodeAt(end - 1) >= 48 && name.charCodeAt(end - 1) <= 57) {
    end -= 1;
  }
  if (end === name.length) {
    return name;
  }
  return end > 0 && name[end - 1] === "$" ? name.slice(0, end - 1) : name.slice(0, end);
}

// A bundler writes a `// path/to/file.js` banner before each module, and the path depends on the build. Such a
// comment is compared by file name only; every other comment is compared as written.
function commentKey(comment: string): string {
  const trimmed = comment.trim();
  const banner = /^\/\/\s*([\w@.\-/]+)$/.exec(trimmed);
  if (banner) {
    return `c/${path.basename(banner[1]).replace(/\.(?:[cm]?[jt]s)$/, "")}`;
  }
  return `c${trimmed}`;
}

function lexLiterals(text: string): LiteralToken[] {
  const tokens: LiteralToken[] = [];
  const source = ts.createSourceFile("bundle.js", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const add = (node: ts.Node, key: string): void => {
    tokens.push({ start: node.getStart(source), end: node.end, key, kind: "literal" });
  };
  const visit = (node: ts.Node): void => {
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
        add(node, `s${(node as ts.StringLiteral).text}`);
        return;
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        add(node, `s${(node as ts.NoSubstitutionTemplateLiteral).text}`);
        return;
      case ts.SyntaxKind.RegularExpressionLiteral:
        add(node, `r${(node as ts.RegularExpressionLiteral).text}`);
        return;
      case ts.SyntaxKind.TemplateExpression: {
        // A bundler renames the variables inside `${...}`, so only the text around them is compared.
        const template = node as ts.TemplateExpression;
        const pieces = [template.head.text, ...template.templateSpans.map((span) => span.literal.text)];
        add(node, `t${pieces.join("${}")}`);
        return;
      }
      case ts.SyntaxKind.PropertyAssignment:
      case ts.SyntaxKind.ShorthandPropertyAssignment: {
        const name = (node as ts.PropertyAssignment).name;
        if (ts.isIdentifier(name)) {
          add(name, `k${name.text}`);
        }
        break;
      }
      case ts.SyntaxKind.PropertyAccessExpression: {
        const name = (node as ts.PropertyAccessExpression).name;
        if (ts.isIdentifier(name)) {
          // Visit the object first so tokens stay in source order.
          visit((node as ts.PropertyAccessExpression).expression);
          add(name, `k${name.text}`);
          return;
        }
        break;
      }
      default:
        break;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // Unminified bundles also keep identifier names and comments, which hold words such as `checkRiba` or a file
  // path. Names are compared as runs too (a bundler's `$1` suffix is ignored); comments must match exactly.
  const commentStarts = new Set<number>();
  const visitAll = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      tokens.push({ start: node.getStart(source), end: node.end, key: stripBundlerSuffix(node.text), kind: "name" });
    }
    if (!commentStarts.has(node.pos)) {
      commentStarts.add(node.pos);
      for (const range of ts.getLeadingCommentRanges(text, node.pos) ?? []) {
        tokens.push({ start: range.pos, end: range.end, key: commentKey(text.slice(range.pos, range.end)), kind: "comment" });
      }
    }
    ts.forEachChild(node, visitAll);
  };
  visitAll(source);
  for (const range of ts.getTrailingCommentRanges(text, source.endOfFileToken.pos) ?? []) {
    tokens.push({ start: range.pos, end: range.end, key: commentKey(text.slice(range.pos, range.end)), kind: "comment" });
  }
  tokens.sort((left, right) => left.start - right.start);
  return tokens;
}

const RUN_LENGTH_BY_KIND: Record<TokenKind, number> = { literal: RUN_LENGTH, name: 4, comment: 1 };

// Calls back with the hash and token indexes of every run of consecutive same-kind tokens.
function forEachRun(tokens: LiteralToken[], callback: (hash: string, indexes: number[]) => void): void {
  for (const kind of ["literal", "name", "comment"] as const) {
    const length = RUN_LENGTH_BY_KIND[kind];
    const indexes: number[] = [];
    tokens.forEach((token, index) => {
      if (token.kind === kind) {
        indexes.push(index);
      }
    });
    if (kind === "literal") {
      // A long prose literal (a prompt, a message) is exact framework text on its own, so it needs no neighbours.
      for (const index of indexes) {
        if (tokens[index].key.length >= LONG_LITERAL_LENGTH) {
          callback(createHash("sha1").update(`long\u0000${tokens[index].key}`).digest("hex").slice(0, HASH_LENGTH), [index]);
        }
      }
    }
    for (let from = 0; from + length <= indexes.length; from += 1) {
      const window = indexes.slice(from, from + length);
      const hash = createHash("sha1")
        .update(`${kind}\u0000${window.map((index) => tokens[index].key).join("\u0000")}`)
        .digest("hex")
        .slice(0, HASH_LENGTH);
      callback(hash, window);
    }
  }
}

function findFrameworkRoot(): string | null {
  let current = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = path.join(current, "package.json");
    if (existsSync(manifest)) {
      try {
        if (JSON.parse(readFileSync(manifest, "utf8")).name === "resuxjs") {
          return current;
        }
      } catch {
        return null;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

function collectJavaScriptFiles(directory: string, found: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(directory).sort();
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(directory, entry);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) {
      if (entry !== "node_modules") {
        collectJavaScriptFiles(full, found);
      }
    } else if (/\.(?:js|mjs|cjs)$/.test(entry) && !entry.endsWith(".d.ts") && stats.size <= MAX_FRAMEWORK_FILE_BYTES) {
      found.push(full);
    }
  }
}

/**
 * Hashes of every run of literals, names and comments in the JavaScript under `dist/halal-core`. The package
 * build calls this once (scripts/record-halal-runs.mjs) and ships the result as `framework-runs.json`.
 */
export function recordFrameworkRuns(distHalalCore: string): { runs: string[]; files: number; sources: string } {
  const runs = new Set<string>();
  const files: string[] = [];
  collectJavaScriptFiles(distHalalCore, files);
  for (const file of files) {
    forEachRun(lexLiterals(readFileSync(file, "utf8")), (hash) => runs.add(hash));
  }
  return {
    runs: [...runs].sort((left, right) => left.localeCompare(right)),
    files: files.length,
    sources: fingerprintFrameworkSources(distHalalCore, files),
  };
}

/**
 * The manifest describes a set of files. If those files change and the manifest does not, the exclusion matches text
 * that is no longer there and stops matching text that is, which weakens every built-output scan silently: nothing
 * fails, the scan just sees more. `npx tsc -b` alone does exactly that, because it rewrites dist and does not run the
 * recording step. So the manifest carries a fingerprint of the files it was recorded from, and loading it compares the
 * two and refuses on a mismatch instead of trusting it.
 */
export function fingerprintFrameworkSources(distHalalCore: string, files: string[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((left, right) => left.localeCompare(right))) {
    hash.update(path.relative(distHalalCore, file).split(path.sep).join("/"));
    hash.update("\u0000");
    hash.update(createHash("sha256").update(readFileSync(file)).digest("hex"));
    hash.update("\n");
  }
  return hash.digest("hex");
}

export function frameworkRunsManifestPath(): string | null {
  const root = findFrameworkRoot();
  return root ? path.join(root, "dist", "halal-core", "scanner", FRAMEWORK_RUNS_MANIFEST) : null;
}

/**
 * The runs recorded when this version of the framework was built. They are read from the shipped manifest and
 * never rebuilt from the installed files, so a rule file edited after the build no longer matches and is
 * scanned. If the manifest is missing or unreadable the set is empty and nothing is left out.
 */
export function getFrameworkOwnLiteralRuns(manifestPath: string | null = frameworkRunsManifestPath()): Set<string> {
  if (cachedRuns && cachedManifestPath === manifestPath) {
    return cachedRuns;
  }
  let runs = new Set<string>();
  if (manifestPath && existsSync(manifestPath)) {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown; runs?: unknown; sources?: unknown };
    if (parsed.version !== MANIFEST_VERSION || typeof parsed.sources !== "string" || !Array.isArray(parsed.runs)) {
      throw new Error(
        `[resux-halal-core] The framework's Halal run manifest at ${manifestPath} is not one this version can trust. `
        + "Rebuild with npm run build, which records it from the dist it ships.",
      );
    }
    const distHalalCore = path.dirname(path.dirname(manifestPath));
    const files: string[] = [];
    collectJavaScriptFiles(distHalalCore, files);
    const actual = fingerprintFrameworkSources(distHalalCore, files);
    if (actual !== parsed.sources) {
      throw new Error(
        `[resux-halal-core] The framework's Halal run manifest at ${manifestPath} describes different files from the ones `
        + "in dist, so it would leave out framework text it never saw and scan text it did. Nothing was scanned on a "
        + "manifest that no longer matches the code. Rebuild with npm run build, which records it from the dist it ships. "
        + "Running npx tsc -b on its own rewrites dist without recording it.",
      );
    }
    runs = new Set(parsed.runs.filter((entry): entry is string => typeof entry === "string"));
  }
  cachedRuns = runs;
  cachedManifestPath = manifestPath;
  return runs;
}

/**
 * Blanks each literal that belongs to a run of consecutive literals identical to a run in the framework's own
 * published code. Everything else is kept, so project code and other dependencies are scanned in full, and a
 * dictionary with a changed or added entry no longer matches in that place and is scanned there.
 */
export function withoutFrameworkOwnLiterals(text: string, runs: Set<string> = getFrameworkOwnLiteralRuns()): string {
  if (runs.size === 0) {
    return text;
  }
  const tokens = lexLiterals(text);
  const exempt = new Uint8Array(tokens.length);
  forEachRun(tokens, (hash, indexes) => {
    if (runs.has(hash)) {
      for (const index of indexes) {
        exempt[index] = 1;
      }
    }
  });
  // Tokens can overlap (a property name is both a key and a name), so blank merged ranges.
  const ranges = tokens
    .filter((_, index) => exempt[index])
    .map((token) => [token.start, token.end] as const)
    .sort((left, right) => left[0] - right[0]);
  let output = "";
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (end <= cursor) {
      continue;
    }
    const from = Math.max(start, cursor);
    output += text.slice(cursor, from) + " ".repeat(end - from);
    cursor = end;
  }
  return output + text.slice(cursor);
}
