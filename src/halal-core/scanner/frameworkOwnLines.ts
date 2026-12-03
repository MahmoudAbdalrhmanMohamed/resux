import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Literals are compared in runs of this many, so a lone word in project code never matches.
const RUN_LENGTH = 3;
const MAX_FRAMEWORK_FILE_BYTES = 8_000_000;

let cachedRuns: Set<string> | null = null;

interface LiteralToken {
  start: number;
  end: number;
  key: string;
}

// Reads the literals out of JavaScript with the TypeScript parser, so regex-versus-division and template
// nesting are decided by the grammar. Bundlers minify code but keep the text inside literals and the names of
// object keys and properties, so the same literals read the same from the framework's own files and from a
// minified bundle. Comments are never tokens. Text that does not parse cleanly still yields the tokens found.
function lexLiterals(text: string): LiteralToken[] {
  const tokens: LiteralToken[] = [];
  const source = ts.createSourceFile("bundle.js", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const add = (node: ts.Node, key: string): void => {
    tokens.push({ start: node.getStart(source), end: node.end, key });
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
  tokens.sort((left, right) => left.start - right.start);
  return tokens;
}

function runKey(tokens: LiteralToken[], from: number): string {
  const parts: string[] = [];
  for (let offset = 0; offset < RUN_LENGTH; offset += 1) {
    parts.push(tokens[from + offset].key);
  }
  return createHash("sha1").update(parts.join("\u0000")).digest("hex");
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
 * Hashes of every run of consecutive literals in Resux's own published JavaScript (`dist`). The built-output scan
 * uses them to leave out the framework's own rule dictionaries, which a serverless target bundles into the server
 * file. If `dist` cannot be found the set is empty and nothing is left out.
 */
export function getFrameworkOwnLiteralRuns(): Set<string> {
  if (cachedRuns) {
    return cachedRuns;
  }
  const runs = new Set<string>();
  const root = findFrameworkRoot();
  const dist = root ? path.join(root, "dist") : null;
  if (dist && existsSync(dist)) {
    const files: string[] = [];
    collectJavaScriptFiles(dist, files);
    for (const file of files) {
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const tokens = lexLiterals(text);
      for (let index = 0; index + RUN_LENGTH <= tokens.length; index += 1) {
        runs.add(runKey(tokens, index));
      }
    }
  }
  cachedRuns = runs;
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
  for (let index = 0; index + RUN_LENGTH <= tokens.length; index += 1) {
    if (runs.has(runKey(tokens, index))) {
      for (let offset = 0; offset < RUN_LENGTH; offset += 1) {
        exempt[index + offset] = 1;
      }
    }
  }
  let output = "";
  let cursor = 0;
  tokens.forEach((token, index) => {
    if (exempt[index]) {
      output += text.slice(cursor, token.start) + " ".repeat(token.end - token.start);
      cursor = token.end;
    }
  });
  return output + text.slice(cursor);
}
