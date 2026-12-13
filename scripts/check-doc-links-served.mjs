#!/usr/bin/env node
// Every documentation link the framework emits has to be a page the documentation actually serves.
//
// The defect this guards is not only a host with no DNS record: a message that points at a real host and a path that
// 404s strands the reader the same way, and nothing in the build noticed either. The links are read from the one place
// the framework builds them, `src/docs-links.ts`, so this check follows the compiler rather than a copy of its output:
// the base URL and the URL itself come from that module, and the paths come from every call to its builder.
//
// Run against a checkout of the documentation repository:
//
//   node scripts/check-doc-links-served.mjs ../docs
//
// The documentation repository keeps a page at `docs/<path>.md` or `docs/<path>/index.md`, so `/guide/getting-started`
// is served when `docs/guide/getting-started.md` exists. Exit 1 lists every link that fails, exit 78 means the check
// could not run at all and is no verdict on the code.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const NO_VERDICT_EXIT_CODE = 78;
const frameworkRoot = path.resolve(import.meta.dirname, "..");
const docsRoot = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
const BUILDER_MODULE = path.join(frameworkRoot, "src", "docs-links.ts");

if (!docsRoot) {
  console.error("Usage: node scripts/check-doc-links-served.mjs <path to a resux-docs checkout>");
  process.exit(2);
}

const builder = await loadBuilder();
if (!builder) process.exit(NO_VERDICT_EXIT_CODE);

const docsHost = new URL(builder.RESUX_DOCS_BASE).host;
const { callSites, bypasses, unreadable } = await scanSource(path.join(frameworkRoot, "src"), docsHost);
const problems = [];

if (callSites.length === 0) {
  problems.push(
    "found no call to resuxDocsUrl in src/, so this check read nothing: either the builder moved or this scan stopped "
    + "matching it, and a check that reads nothing cannot report a broken link",
  );
}

for (const site of callSites) {
  if (await resolveDocsPage(docsRoot, site.path)) continue;
  const target = trimSlashes(site.path.split("#")[0]);
  problems.push(
    `${site.where} links to ${builder.resuxDocsUrl(site.path)}, and the documentation serves no page for it `
    + `(looked for docs/${target}.md and docs/${target}/index.md)`,
  );
}

for (const bypass of bypasses) {
  problems.push(
    `${bypass.where} writes ${bypass.url} directly instead of building it with resuxDocsUrl, so a change to the docs `
    + "base would leave that link behind",
  );
}

for (const link of unreadable) {
  problems.push(`${link.where} builds a documentation link from a value this check cannot read, so it cannot be verified`);
}

if (problems.length > 0) {
  console.error("A documentation link that no page serves:");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(`\nChecked ${callSites.length} link(s) against the documentation in ${docsRoot}.`);
  process.exit(1);
}

console.log(
  `[docs-links] ${callSites.length} documentation link(s), every one a page the docs serve: `
  + callSites.map((site) => builder.resuxDocsUrl(site.path)).join(", "),
);

/** The framework's own builder, so this check cannot drift from the URLs the compiler emits. */
async function loadBuilder() {
  try {
    const module = await import(pathToFileURL(BUILDER_MODULE).href);
    if (typeof module.resuxDocsUrl !== "function" || typeof module.RESUX_DOCS_BASE !== "string") {
      throw new Error("the module exists but does not export resuxDocsUrl and RESUX_DOCS_BASE");
    }
    return module;
  } catch (error) {
    console.error(`[docs-links] could not load the framework's documentation builder at ${BUILDER_MODULE}:`);
    console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    console.error("This check reads the links the framework builds, so without that module it is no verdict on the code.");
    return undefined;
  }
}

/** Every call to the builder in src/, with the literal path it passes, plus any link that bypasses it. */
async function scanSource(directory, docsHost) {
  const callSites = [];
  const bypasses = [];
  const unreadable = [];
  const builderRelative = path.relative(frameworkRoot, BUILDER_MODULE);
  for (const file of await typescriptFiles(directory)) {
    const source = await readFile(file, "utf8");
    const tokens = tokenize(source);
    const relative = path.relative(frameworkRoot, file);
    const where = (index) => `${relative}:${lineAt(source, index)}`;
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.type === "ident" && token.value === "resuxDocsUrl" && tokens[index + 1]?.value === "(") {
        // The declaration itself, and a call whose argument is not a literal this check can read.
        const declaration = tokens[index - 1]?.value === "function";
        const argument = tokens[index + 2];
        const readable = argument?.type === "string" && argument.closed && !argument.interpolated;
        if (declaration) continue;
        if (readable) callSites.push({ path: argument.value, where: where(token.index) });
        else unreadable.push({ where: where(token.index) });
        continue;
      }
      // A link that skips the builder is reported even when its path happens to exist: it is the copy that drifts.
      if (token.type === "string" && !token.interpolated && relative !== builderRelative && token.value.includes(docsHost)) {
        bypasses.push({ url: urlIn(token.value, docsHost), where: where(token.index) });
      }
    }
  }
  return { callSites, bypasses, unreadable };
}

/** The documentation URL inside a longer string, so the report names the link rather than the sentence around it. */
function urlIn(value, docsHost) {
  const escaped = docsHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`https?://${escaped}[^\\s"'\u0060)]*`).exec(value);
  return match?.[0] ?? value;
}

async function typescriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await typescriptFiles(full));
    else if (entry.name.endsWith(".ts")) files.push(full);
  }
  return files;
}

/** The page the documentation repository keeps for a path, or undefined when it keeps none. */
async function resolveDocsPage(root, docsPath) {
  const trimmed = trimSlashes(docsPath.split("#")[0]);
  const candidates = trimmed === ""
    ? [path.join(root, "docs", "index.md"), path.join(root, "docs", "README.md")]
    : [
        path.join(root, "docs", `${trimmed}.md`),
        path.join(root, "docs", trimmed, "index.md"),
        path.join(root, "docs", trimmed, "README.md"),
      ];
  for (const candidate of candidates) {
    if (await isFile(candidate)) return candidate;
  }
  return undefined;
}

async function isFile(candidate) {
  try {
    return (await stat(candidate)).isFile();
  } catch {
    return false;
  }
}

function trimSlashes(value) {
  return value.replace(/^\/+/, "").replace(/\/+$/, "");
}

function lineAt(source, index) {
  let line = 1;
  for (let cursor = 0; cursor < index && cursor < source.length; cursor += 1) {
    if (source[cursor] === "\n") line += 1;
  }
  return line;
}

/**
 * A small tokenizer rather than a pattern: it has to tell a call to the builder from the same word inside a comment or
 * a plain string, and the calls that matter sit inside template interpolations, which are code and have to be read as
 * code. It yields identifiers, string literals with their value, and punctuation, and skips comments.
 */
function tokenize(source, offset = 0) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    const next = source[index + 1];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    if (character === "/" && startsRegularExpression(tokens)) {
      const start = index;
      index = skipRegularExpression(source, index);
      tokens.push({ type: "regex", value: source.slice(start, index), index: offset + start });
      continue;
    }
    if (character === '"' || character === "'") {
      const start = index;
      const scanned = scanString(source, index);
      tokens.push({ type: "string", value: scanned.value, closed: scanned.closed, interpolated: false, index: offset + start });
      index = scanned.end;
      continue;
    }
    if (character === "`") {
      const start = index;
      index = readTemplate(source, index, offset, tokens);
      tokens.push({ type: "template-start", value: "", index: offset + start });
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      const start = index;
      while (index < source.length && /[A-Za-z0-9_$]/.test(source[index])) index += 1;
      tokens.push({ type: "ident", value: source.slice(start, index), index: offset + start });
      continue;
    }
    if (/[0-9]/.test(character)) {
      const start = index;
      while (index < source.length && /[0-9A-Za-z._]/.test(source[index])) index += 1;
      tokens.push({ type: "number", value: source.slice(start, index), index: offset + start });
      continue;
    }
    tokens.push({ type: "punct", value: character, index: offset + index });
    index += 1;
  }
  return tokens;
}

/**
 * A template literal is text with code inside it. Its text is pushed as a string token and each interpolation is
 * tokenized as the code it is, so a call the compiler makes inside a message is found rather than skipped.
 */
function readTemplate(source, start, offset, tokens) {
  let index = start + 1;
  let text = "";
  let interpolated = false;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      text += source.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (character === "`") {
      tokens.push({ type: "string", value: text, closed: true, interpolated, index: offset + start });
      return index + 1;
    }
    if (character === "$" && source[index + 1] === "{") {
      const open = index + 1;
      const close = findMatchingBrace(source, open);
      if (text) tokens.push({ type: "string", value: text, closed: true, interpolated: true, index: offset + start });
      tokens.push(...tokenize(source.slice(open + 1, close), offset + open + 1));
      text = "";
      interpolated = true;
      index = close + 1;
      continue;
    }
    text += character;
    index += 1;
  }
  tokens.push({ type: "string", value: text, closed: false, interpolated, index: offset + start });
  return index;
}

function findMatchingBrace(source, openIndex) {
  let depth = 0;
  let index = openIndex;
  while (index < source.length) {
    const character = source[index];
    if (character === '"' || character === "'") {
      index = scanString(source, index).end;
      continue;
    }
    if (character === "`") {
      const skip = [];
      index = readTemplate(source, index, 0, skip);
      continue;
    }
    if (character === "{") depth += 1;
    if (character === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return index;
}

function scanString(source, start) {
  const quote = source[start];
  let index = start + 1;
  let value = "";
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      value += source.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (character === quote) return { value, closed: true, end: index + 1 };
    if (character === "\n") return { value, closed: false, end: index };
    value += character;
    index += 1;
  }
  return { value, closed: false, end: index };
}

/** A slash is a division unless what came before it could end a value. */
function startsRegularExpression(tokens) {
  const previous = tokens[tokens.length - 1];
  if (!previous) return true;
  if (previous.type === "ident") {
    return ["return", "typeof", "case", "in", "of", "new", "delete", "void", "throw"].includes(previous.value);
  }
  if (previous.type === "punct") return ![")", "]", "}"].includes(previous.value);
  return false;
}

function skipRegularExpression(source, start) {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "\n") return index;
    if (character === "[") inClass = true;
    else if (character === "]") inClass = false;
    else if (character === "/" && !inClass) return index + 1;
    index += 1;
  }
  return index;
}
