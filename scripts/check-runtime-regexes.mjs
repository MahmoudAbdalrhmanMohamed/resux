// Guards the client runtime against regular expressions that can be driven into
// super-linear backtracking.
//
// WHY THIS EXISTS
// The browser runtime is not a .js file. src/runtime/client-source/part-*.ts each hold their
// JavaScript as a `String.raw` template literal, and getClientRuntimeSource() concatenates them
// into the string that ships. SonarCloud parses those files as modules, so the code inside the
// literals is a string to it: all eleven parts report ncloc > 0 with functions = 0 and
// complexity = 0, and no rule of any kind fires inside the 12 079 lines of client runtime. On
// 2026-12-10 that blind spot shipped a `sizes` parser that took 23.6 s on a 4 000-character
// value, while the quality gate read green.
//
// WHY TWO STEPS, AND WHY NEITHER IS REDUNDANT
// They cover two different classes of backtracking, and each one misses what the other catches.
//
// Step A, static: eslint-plugin-regexp's `no-super-linear-backtracking` over the concatenated
// string. Its model is quantifier ambiguity: two quantifiers that can exchange the same
// characters, or a quantified group containing an unbounded quantifier. It catches those even
// when the pattern is assembled at runtime with `new RegExp("^" + prefix + suffix)`, which no
// source-level analyzer sees. It does not model the other class at all: a bare quantifier
// against a failing end anchor, `/X+$/`, re-attempts at every start position and is quadratic in
// V8 by measurement (32 ms for 10 000 slashes), yet it contains no ambiguity, so the rule stays
// silent. Probed against eight known shapes it flagged one.
//
// Step B, dynamic: a bounded timing sweep over every regex literal in the concatenated string.
// It generates the input shapes that target a pattern's structure, measures the cost at two
// input sizes ten times apart, and fails when the cost grows super-linearly. This is the step
// that catches the trailing-anchor class, and it is the only step that can say "this pattern is
// quadratic" rather than "this pattern looks ambiguous".
//
// What the sweep cannot see at all is a pattern with no literal in the source. The two
// table-insertion patterns in part-06 are assembled as
// `new RegExp("^" + leadingMarkers + "<tr(?=[\\s>])")`, so there is no literal for the sweep to
// drive and it never runs them. For that class step A is the only coverage, and a green sweep
// says nothing about it. Neither step can be dropped as redundant with the other.
//
// WHY IT ASSERTS A RATIO AND NEVER MILLISECONDS
// A guard that fails on a slow runner is worse than no guard, because it teaches everyone to
// ignore it. Wall-clock time is machine-dependent; the ratio between two sizes of the same
// pattern is not. Linear predicts 10 for a ten-times-larger input, quadratic predicts 100, so
// the limit sits at 25: a machine ten times slower multiplies both measurements by ten and
// leaves the ratio untouched. Absolute milliseconds appear only as a floor (below it, timing is
// noise and the ratio is not trusted) and as a ceiling so far above any linear cost for 200 KB
// that reaching it is proof of super-linear behaviour on any hardware.
//
// KNOWN FINDINGS
// scripts/runtime-regex-baseline.json lists the findings that were already present when this
// check landed. A baselined finding is reported and does not fail the build; a new one does, and
// an entry that stops failing is reported as stale so the file gets cleaned up. Removing an
// entry only after the pattern is fixed is what keeps this green today without pretending the
// backlog is empty.
//
// Every entry's `note` says why the pattern is known and what to check when it stops failing, so
// a stale report names the thing to investigate instead of only a line that moved. A new entry
// gets a TODO note: --update-baseline keeps existing notes by key and refuses to invent reasons.
//
// Usage:
//   node scripts/check-runtime-regexes.mjs                  check (needs dist/, so run after build)
//   node scripts/check-runtime-regexes.mjs --update-baseline rewrite the baseline from this run
//   node scripts/check-runtime-regexes.mjs --verbose        print every measured pattern

import { readFileSync, writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const baselinePath = path.join(here, "runtime-regex-baseline.json");
const TODO_NOTE = "TODO: say why this pattern is known and what to check when it stops failing";

// Sizes are ten apart so a linear pattern predicts 10 and a quadratic one predicts 100.
const SMALL = 20_000;
const LARGE = 200_000;
const REPEATS = 3;
const RATIO_LIMIT = 25;
const FLOOR_MS = 0.05;
const CEILING_MS = 500;
const WORKER_DEADLINE_MS = 3_000;

const argv = new Set(process.argv.slice(2));
const verbose = argv.has("--verbose");
const updateBaseline = argv.has("--update-baseline");

async function loadClientRuntimeSource() {
  const distEntry = path.join(repoRoot, "dist", "runtime", "index.js");
  let mod;
  try {
    mod = await import(pathToFileURL(distEntry).href);
  } catch (error) {
    console.error(`check-runtime-regexes: cannot load ${distEntry}. Run \`npm run build\` first.`);
    console.error(String(error?.message || error));
    process.exit(1);
  }
  if (typeof mod.getClientRuntimeSource !== "function") {
    console.error("check-runtime-regexes: dist/runtime/index.js does not export getClientRuntimeSource().");
    process.exit(1);
  }
  return mod.getClientRuntimeSource();
}

// Every regex literal in a JS source string, with a scanner rather than a regex, so escapes and
// character classes cannot confuse it. A literal only counts when the character before it cannot
// end an expression, which is what keeps `a / b` out.
function regexLiterals(source) {
  const found = [];
  let index = 0;
  while (index < source.length) {
    if (source[index] !== "/" || source[index + 1] === "/" || source[index + 1] === "*") {
      index += 1;
      continue;
    }
    let before = index - 1;
    while (before >= 0 && (source[before] === " " || source[before] === "\t")) before -= 1;
    const previous = before >= 0 ? source[before] : "";
    const canStart = previous === "" || "=(:,!&|?{[;>+-*%~^\n".includes(previous);
    if (!canStart) {
      index += 1;
      continue;
    }
    let cursor = index + 1;
    let inClass = false;
    let escaped = false;
    let closed = false;
    while (cursor < source.length) {
      const character = source[cursor];
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === "[") inClass = true;
      else if (character === "]") inClass = false;
      else if (character === "/" && !inClass) { closed = true; break; }
      else if (character === "\n") break;
      cursor += 1;
    }
    if (!closed) {
      index += 1;
      continue;
    }
    let flagEnd = cursor + 1;
    while (flagEnd < source.length && /[a-z]/i.test(source[flagEnd])) flagEnd += 1;
    const body = source.slice(index + 1, cursor);
    const flags = source.slice(cursor + 1, flagEnd);
    if (body.length > 0) found.push({ body, flags, literal: `/${body}/${flags}` });
    index = flagEnd;
  }
  return found;
}

// One worker per pattern, so a pattern that hangs costs one deadline instead of the run.
// Rows arrive as they are measured, so a shape that never finishes is reported with the
// evidence gathered before it instead of swallowing the pattern.
function measurePattern(candidate) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./runtime-regex-worker.mjs", import.meta.url), {
      workerData: { body: candidate.body, flags: candidate.flags, small: SMALL, large: LARGE, repeats: REPEATS, floorMs: FLOOR_MS, ceilingMs: CEILING_MS },
    });
    const rows = [];
    let currentShape = null;
    let currentSmall = null;
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      worker.terminate();
      resolve({ ...outcome, rows });
    };
    const deadline = setTimeout(() => finish({ timedOut: true, hangingShape: currentShape, hangingSmall: currentSmall }), WORKER_DEADLINE_MS);
    worker.on("message", (message) => {
      if (settled) return;
      if (message.type === "start") { currentShape = message.label; currentSmall = null; }
      if (message.type === "small") currentSmall = message.small;
      if (message.type === "row") {
        rows.push(message.row);
        // One failing shape is enough; the rest of the pattern does not need measuring.
        if (message.row.verdict === "fail") finish({});
      }
      if (message.type === "done") finish({});
    });
    worker.on("error", (error) => finish({ error: String(error?.message || error) }));
  });
}

async function runStatic(source) {
  let ESLint;
  let regexpPlugin;
  try {
    ({ ESLint } = await import("eslint"));
    regexpPlugin = (await import("eslint-plugin-regexp")).default;
  } catch (error) {
    console.error("check-runtime-regexes: eslint and eslint-plugin-regexp must be installed.");
    console.error(String(error?.message || error));
    process.exit(1);
  }
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.js"],
        languageOptions: { ecmaVersion: "latest", sourceType: "module" },
        plugins: { regexp: regexpPlugin },
        rules: { "regexp/no-super-linear-backtracking": "error" },
      },
    ],
  });
  const [result] = await eslint.lintText(source, { filePath: "client-runtime.js" });
  return result.messages
    .filter((message) => message.ruleId === "regexp/no-super-linear-backtracking")
    .map((message) => {
      const line = source.split("\n")[message.line - 1] || "";
      const enclosing = regexLiterals(line).find((literal) => {
        const start = line.indexOf(`/${literal.body}/`);
        return start >= 0 && message.column - 1 >= start && message.column - 1 <= start + literal.body.length + 2;
      });
      // A pattern assembled at runtime has no literal to key on, so the line itself is the
      // identity: stable across unrelated edits, unlike a line number.
      const trimmed = line.trim();
      return {
        key: `regexp/no-super-linear-backtracking::${enclosing ? enclosing.literal : trimmed}`,
        pattern: enclosing ? enclosing.literal : trimmed,
        line: message.line,
        message: message.message,
      };
    });
}

function readBaseline() {
  try {
    return JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch {
    return { static: [], dynamic: [] };
  }
}

function formatMs(value) {
  return value >= 10 ? `${value.toFixed(1)}ms` : `${value.toFixed(2)}ms`;
}

async function main() {
  const source = await loadClientRuntimeSource();
  const baseline = readBaseline();

  const staticFindings = await runStatic(source);
  const staticKeys = new Set(baseline.static.map((entry) => entry.key));

  const candidates = new Map();
  for (const literal of regexLiterals(source)) {
    if (!candidates.has(literal.literal)) candidates.set(literal.literal, literal);
  }

  const dynamicFindings = [];
  const measured = [];
  for (const candidate of candidates.values()) {
    const outcome = await measurePattern(candidate);
    if (outcome.error) {
      measured.push({ pattern: candidate.literal, note: `not measurable: ${outcome.error}` });
      continue;
    }
    if (outcome.timedOut) {
      const where = outcome.hangingShape ? `shape ${outcome.hangingShape} ` : "";
      const before = outcome.hangingSmall !== null && outcome.hangingSmall !== undefined ? ` after ${formatMs(outcome.hangingSmall)} at ${SMALL} characters` : "";
      dynamicFindings.push({
        key: candidate.literal,
        pattern: candidate.literal,
        shape: outcome.hangingShape || "deadline",
        small: outcome.hangingSmall ?? null,
        large: null,
        ratio: null,
        reason: `${where}did not finish inside ${WORKER_DEADLINE_MS} ms${before}`,
      });
      continue;
    }
    for (const row of outcome.rows) {
      if (verbose) measured.push({ pattern: candidate.literal, ...row });
      if (row.verdict !== "fail") continue;
      dynamicFindings.push({
        key: candidate.literal,
        pattern: candidate.literal,
        shape: row.label,
        small: row.small,
        large: row.large,
        ratio: row.ratio,
        reason: row.reason,
      });
      break;
    }
  }

  const dynamicKeys = new Set(baseline.dynamic.map((entry) => entry.key));

  if (updateBaseline) {
    const previousNotes = new Map(
      [...(baseline.static ?? []), ...(baseline.dynamic ?? [])]
        .filter((entry) => typeof entry.note === "string" && entry.note.trim() && entry.note !== TODO_NOTE)
        .map((entry) => [entry.key, entry.note]),
    );
    const noteFor = (key) => previousNotes.get(key) ?? TODO_NOTE;
    const next = {
      _why: "Known super-linear regexes in the concatenated client runtime. A finding listed here is reported and does not fail the build; anything not listed fails it. Remove an entry once the pattern is fixed: a baselined finding that stops failing is reported as stale.",
      static: staticFindings.map((finding) => ({ key: finding.key, pattern: finding.pattern, note: noteFor(finding.key) })),
      dynamic: dynamicFindings.map((finding) => ({
        key: finding.key,
        pattern: finding.pattern,
        shape: finding.shape,
        ratio: finding.ratio === null ? null : Number(finding.ratio.toFixed(1)),
        evidence: finding.reason,
        note: noteFor(finding.key),
      })),
    };
    writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`check-runtime-regexes: baseline rewritten with ${next.static.length} static and ${next.dynamic.length} dynamic findings.`);
    const undocumented = [...next.static, ...next.dynamic].filter((entry) => entry.note === TODO_NOTE).length;
    if (undocumented) {
      console.log(`check-runtime-regexes: ${undocumented} entr${undocumented === 1 ? "y" : "ies"} still ${undocumented === 1 ? "has" : "have"} a TODO note. Say why the pattern is known and what to check when it stops failing.`);
    }
    return;
  }

  const newStatic = staticFindings.filter((finding) => !staticKeys.has(finding.key));
  const newDynamic = dynamicFindings.filter((finding) => !dynamicKeys.has(finding.key));
  const staleStatic = baseline.static.filter((entry) => !staticFindings.some((finding) => finding.key === entry.key));
  const staleDynamic = baseline.dynamic.filter((entry) => !dynamicFindings.some((finding) => finding.key === entry.key));

  console.log(`client runtime: ${source.length} bytes, ${source.split("\n").length} lines, ${candidates.size} distinct regex literals`);
  console.log(`step A (static, eslint-plugin-regexp): ${staticFindings.length} finding(s), ${staticFindings.length - newStatic.length} baselined, ${newStatic.length} new`);
  console.log(`step B (dynamic, ratio sweep): ${dynamicFindings.length} failing pattern(s), ${dynamicFindings.length - newDynamic.length} baselined, ${newDynamic.length} new`);

  for (const finding of staticFindings) {
    const known = staticKeys.has(finding.key);
    console.log(`  ${known ? "known" : "NEW  "} static  ${finding.pattern}`);
  }
  for (const finding of dynamicFindings) {
    const known = dynamicKeys.has(finding.key);
    const numbers = finding.ratio === null ? finding.reason : `${formatMs(finding.small)} -> ${formatMs(finding.large)} on ${finding.shape}, ratio ${finding.ratio.toFixed(1)}`;
    console.log(`  ${known ? "known" : "NEW  "} dynamic ${finding.pattern}  (${numbers})`);
  }
  for (const entry of staleStatic) console.log(`  stale static  ${entry.key} no longer reported, remove it from the baseline`);
  const unexplained = [...baseline.static, ...baseline.dynamic].filter((entry) => !entry.note || entry.note === TODO_NOTE);
  if (unexplained.length) {
    console.log(`  ${unexplained.length} baseline entr${unexplained.length === 1 ? "y has" : "ies have"} no note saying why it is known`);
  }
  for (const entry of staleDynamic) console.log(`  stale dynamic ${entry.key} no longer fails, remove it from the baseline`);

  if (verbose) {
    for (const row of measured) {
      if (row.note) console.log(`  skipped ${row.pattern}: ${row.note}`);
      else console.log(`  measured ${row.pattern} ${row.label} ${formatMs(row.small)} -> ${formatMs(row.large)} ratio ${row.ratio === null ? "n/a" : row.ratio.toFixed(1)} ${row.verdict}`);
    }
  }

  if (newStatic.length || newDynamic.length) {
    console.error("");
    console.error(`check-runtime-regexes: ${newStatic.length + newDynamic.length} new super-linear finding(s).`);
    console.error("Fix the pattern, or record it in scripts/runtime-regex-baseline.json with a note saying why it is acceptable.");
    process.exit(1);
  }
  console.log("check-runtime-regexes: no new super-linear patterns.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
