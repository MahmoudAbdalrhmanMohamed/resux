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
// quadratic" rather than "this pattern looks ambiguous". The count it prints is distinct
// literals, not occurrences: one pattern written in three files counts once. It is not a coverage
// number either, since a pattern assembled at runtime never appears in it.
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
// leaves the ratio untouched. That argument holds for uniform slowdown, which contention is not:
// at 20 000 characters a run is dominated by the scheduler, at 200 000 by the work. So a row fails
// only when two things are true: the ratio exceeds 25, and the larger measurement exceeds the
// smaller by at least 10 ms of real time. The second condition is what keeps a few milliseconds of
// scheduler jitter from reading as growth, and it is also what stops the ratio from being fooled
// in the other direction, where a tiny denominator caps a genuine quadratic just under the limit.
// Absolute milliseconds never decide a verdict on their own. A third number, the ceiling, only
// decides whether to attempt the large measurement at this size or measure the pattern at a
// smaller pair instead. Each shape is timed several times and the minimum is used, because the
// scheduler can add time but never subtract it.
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
// --update-baseline rewrites the file from a run, so it can absorb a finding in one command. That
// is for recording what is already there and never for making a check pass: adding an entry needs
// a stated reason in the pull request, and this file is reviewed like code.
//
// Usage:
//   node scripts/check-runtime-regexes.mjs                  check (needs dist/, so run after build)
//   node scripts/check-runtime-regexes.mjs --update-baseline rewrite the baseline from this run
//   node scripts/check-runtime-regexes.mjs --verbose        print every measured pattern

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import * as espree from "espree";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const baselinePath = path.join(here, "runtime-regex-baseline.json");
const TODO_NOTE = "TODO: say why this pattern is known and what to check when it stops failing";

// Sizes are ten apart so a linear pattern predicts 10 and a quadratic one predicts 100.
// Two sizes ten times apart, largest pair first. A pattern too slow to measure at one pair is
// re-measured at the next pair down, because the ratio is scale-free: a quadratic pattern shows
// the same hundredfold growth at 500 and 5 000 characters as at 20 000 and 200 000, and it
// finishes in milliseconds instead of sitting out a deadline. Without the ladder a slow but
// linear pattern could only be judged on absolute time, which is the one thing this check
// refuses to do.
const SIZE_LADDER = [
  { small: 20_000, large: 200_000 },
  { small: 2_000, large: 20_000 },
  { small: 500, large: 5_000 },
];
const REPEATS = 3;
const RATIO_LIMIT = 25;
// Timer noise, nothing more. The floor stops a measurement of a few microseconds being divided
// into a real millisecond numerator.
const FLOOR_MS = 0.05;
// The margin that decides whether a ratio is evidence. A ratio alone can lie in either direction:
// divide by a floor-capped 2 ms and a genuine quadratic scoring 0.5 ms to 50 ms reads as exactly
// 25, which is not greater than the limit, so it passes. So a row fails only when the ratio
// exceeds the limit AND the larger measurement exceeds the smaller by this much in absolute time,
// which is what separates real growth from a floor artefact or scheduler noise. 10 ms comes from
// the measurements, not from taste: the worst false-positive growth seen on a saturated two-core
// box was 3.5 ms, and the smallest growth of any genuinely quadratic pattern this repo has
// measured is 124 ms, so 10 ms sits about three times above the noise and twelve times below the
// signal.
const MIN_GROWTH_MS = 10;
// Not a verdict. It only stops a measurement that will not finish so the pattern can be measured
// at a smaller pair, instead of failing on a number a loaded runner can inflate.
const CEILING_MS = 100;
const WORKER_DEADLINE_MS = 3_000;

const argv = new Set(process.argv.slice(2));
const verbose = argv.has("--verbose");
const updateBaseline = argv.has("--update-baseline");

// The list below is manual. A new emitted chunk needs its own entry here, or it ships unmeasured: the
// compiler also emits per-component, plugin and island .mjs chunks that nothing in this file reads yet.
//
// Every source the browser is served, not just the main one. The media runtime ships as its own
// lazy chunk through getClientRuntimeMediaSource(), and a guard that reads only the concatenated
// main runtime cannot see a pattern inside it: 82 911 bytes went unanalysed while the check read
// green. Each source carries a label so a finding says which chunk it came from, and the baseline
// keys on that label, so an entry for one chunk can never silence a finding in another.
async function loadClientRuntimeSources() {
  const distEntry = path.join(repoRoot, "dist", "runtime", "index.js");
  let mod;
  try {
    mod = await import(pathToFileURL(distEntry).href);
  } catch (error) {
    console.error(`check-runtime-regexes: cannot load ${distEntry}. Run \`npm run build\` first.`);
    console.error(String(error?.message || error));
    process.exit(1);
  }
  const sources = [
    { label: "client-runtime", exported: "getClientRuntimeSource" },
    { label: "media-runtime", exported: "getClientRuntimeMediaSource" },
  ];
  const loaded = sources.map(({ label, exported }) => {
    if (typeof mod[exported] !== "function") {
      console.error(`check-runtime-regexes: dist/runtime/index.js does not export ${exported}().`);
      process.exit(1);
    }
    return { label, source: mod[exported]() };
  });
  // The server runtime is a real module, not a string in a template literal, so the static step already sees it
  // through eslint. The sweep does not: it reads only the client sources, which left every server-side pattern
  // measured by reading alone. Reading the built file closes that without a second list to keep in step, because
  // the build is the same dist the stamp already certifies.
  const serverRuntimeFile = path.join(repoRoot, "dist", "runtime", "index.js");
  let serverRuntimeSource;
  try {
    serverRuntimeSource = readFileSync(serverRuntimeFile, "utf8");
  } catch (error) {
    console.error(`check-runtime-regexes: cannot read ${serverRuntimeFile}. Run \`npm run build\` first.`);
    console.error(String(error?.message || error));
    process.exit(1);
  }
  return [...loaded, { label: "server-runtime", source: serverRuntimeSource }];
}

// Every regex literal in the concatenated runtime, read from its syntax tree rather than from its
// text. The text is not the program: a comment or a string that happens to contain something that
// looks like a regex is not a regex, and measuring one would put a phantom entry in the baseline
// that no fix can ever clear. A pattern quoted in a comment beside the code that replaced it is
// exactly that case, and it happened on the first merge this check met.
function regexLiteralsInRuntime(source) {
  const parse = espree.parse ?? espree.default?.parse;
  if (typeof parse !== "function") {
    console.error("check-runtime-regexes: espree is installed but does not expose parse().");
    process.exit(1);
  }
  let ast;
  for (const sourceType of ["script", "module"]) {
    try {
      ast = parse(source, { ecmaVersion: "latest", sourceType, comment: false });
      break;
    } catch (error) {
      if (sourceType === "module") {
        console.error(`check-runtime-regexes: the concatenated client runtime does not parse, so its regex literals cannot be enumerated: ${error?.message || error}`);
        process.exit(1);
      }
    }
  }
  const found = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node.type === "Literal" && node.regex) {
      const body = node.regex.pattern;
      const flags = node.regex.flags;
      if (body.length > 0) found.push({ body, flags, literal: `/${body}/${flags}` });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "regex" || key === "loc" || key === "range" || key === "parent") continue;
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(ast);
  return found;
}

// Every regex literal on one line of JS, with a scanner rather than a regex, so escapes and
// character classes cannot confuse it. A literal only counts when the character before it cannot
// end an expression, which is what keeps `a / b` out. Used only to name the literal a static
// finding points at, where the line is real code by definition.
function regexLiteralsInLine(source) {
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

// One worker per pattern and size pair, so a pattern that hangs costs one deadline instead of the
// run. Rows arrive as they are measured, so a shape that never finishes is reported with the
// evidence gathered before it instead of swallowing the pattern.
export function measureAtSize(candidate, pair) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./runtime-regex-worker.mjs", import.meta.url), {
      workerData: { body: candidate.body, flags: candidate.flags, small: pair.small, large: pair.large, repeats: REPEATS, floorMs: FLOOR_MS, ceilingMs: CEILING_MS, ratioLimit: RATIO_LIMIT, minGrowthMs: MIN_GROWTH_MS },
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
      if (message.error) { finish({ error: message.error }); return; }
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
    worker.on("exit", (code) => finish({ error: `worker exited with code ${code} without returning a verdict` }));
  });
}

// The largest pair first, then smaller ones, and judged from whichever run produced a verdict. A
// hang or a measurement past the ceiling is a reason to measure at a smaller size, not a finding:
// only a ratio can fail a pattern.
async function measurePattern(candidate) {
  let outcome = null;
  for (let rung = 0; rung < SIZE_LADDER.length; rung += 1) {
    const pair = SIZE_LADDER[rung];
    outcome = { ...(await measureAtSize(candidate, pair)), pair };
    if (rung === SIZE_LADDER.length - 1 || outcome.error || outcome.rows.some((row) => row.verdict === "fail")) break;
    const tooSlow = outcome.rows?.some((row) => row.tooSlow);
    if (outcome.timedOut || tooSlow) continue;
    break;
  }
  return outcome;
}

export function incompleteRegexMeasurement(outcome) {
  if (outcome.error) return `not measurable: ${outcome.error}`;
  if (outcome.rows.some((row) => row.verdict === "fail")) return undefined;
  if (outcome.timedOut) {
    const bound = WORKER_DEADLINE_MS / Math.max(outcome.hangingSmall ?? 0, FLOOR_MS);
    if (outcome.hangingSmall == null || bound <= RATIO_LIMIT) {
      const pair = outcome.pair ?? SIZE_LADDER[0];
      return `inconclusive: the worker did not finish within ${WORKER_DEADLINE_MS} ms at ${pair.small} -> ${pair.large} characters`;
    }
    return undefined;
  }
  const notAttempted = outcome.rows.find((row) => row.tooSlow);
  if (notAttempted) return `${notAttempted.label}: ${notAttempted.reason}`;
  return outcome.rows.length ? undefined : "not measurable: worker returned no measurements";
}

async function runStatic(source, label) {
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
  const [result] = await eslint.lintText(source, { filePath: `${label}.js` });
  return result.messages
    .filter((message) => message.ruleId === "regexp/no-super-linear-backtracking")
    .map((message) => {
      const line = source.split("\n")[message.line - 1] || "";
      const enclosing = regexLiteralsInLine(line).find((literal) => {
        const start = line.indexOf(`/${literal.body}/`);
        return start >= 0 && message.column - 1 >= start && message.column - 1 <= start + literal.body.length + 2;
      });
      // A pattern assembled at runtime has no literal to key on, so the line itself is the
      // identity: stable across unrelated edits, unlike a line number.
      const trimmed = line.trim();
      return {
        key: `${label}::regexp/no-super-linear-backtracking::${enclosing ? enclosing.literal : trimmed}`,
        source: label,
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

// Refuse to measure a stale build. This check reads dist/runtime, so a run after a failed or skipped
// build quietly measures the previous one and reports green on code that is not there. CI is protected
// because `npm run quality` chains build && check; a developer running the check on its own is not, and a
// build that dies during the emit phase is exactly how that happens.
//
// The build writes dist/runtime-build-stamp.json as its last step on success (scripts/stamp-runtime-build.mjs,
// last entry in the `build` script). Nothing here compares dist chunk mtimes: a leftover file from an older
// build, a chunk this build did not emit, or a partially written chunk all stop mattering. The only question
// is whether a build that ran to completion started after the newest change under src/runtime. A build that
// fails part-way never reaches the stamp, so the stamp stays at the previous build and is older than the
// source that changed, and this refuses.
function newestMtimeUnder(dir) {
  let newest = null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const mtime = entry.isDirectory() ? newestMtimeUnder(full) : statSync(full).mtimeMs;
    if (mtime !== null && (newest === null || mtime > newest)) newest = mtime;
  }
  return newest;
}

// The stamp certifies that a build ran, not that dist matches the source: touching the stamp makes a stale tree
// pass. It guards against accidental staleness only, and build and check must stay in one job, because a split would
// need dist carried with source mtimes preserved.
function assertBuildStampIsFresh() {
  const stampPath = path.join(repoRoot, "dist", "runtime-build-stamp.json");
  let stampMtime;
  try {
    stampMtime = statSync(stampPath).mtimeMs;
  } catch {
    console.error("check-runtime-regexes: no build stamp at dist/runtime-build-stamp.json, so there is no completed build to measure. Run `npm run build` first, then run the check again. This check never builds for you.");
    process.exit(1);
  }
  const newestSource = newestMtimeUnder(path.join(repoRoot, "src", "runtime"));
  if (newestSource !== null && newestSource > stampMtime) {
    console.error("check-runtime-regexes: the last completed build (dist/runtime-build-stamp.json) is older than the newest file under src/runtime, so this run would measure a stale build. Run `npm run build` first, then run the check again. This check never builds for you.");
    process.exit(1);
  }
}

async function main() {
  assertBuildStampIsFresh();
  const sources = await loadClientRuntimeSources();
  const baseline = readBaseline();

  const staticFindings = [];
  const staticKeys = new Set(baseline.static.map((entry) => entry.key));

  const candidates = new Map();
  const literalsBySource = new Map();
  for (const { label, source } of sources) {
    staticFindings.push(...(await runStatic(source, label)));
    let distinct = 0;
    for (const literal of regexLiteralsInRuntime(source)) {
      const key = `${label}|${literal.literal}`;
      if (candidates.has(key)) continue;
      candidates.set(key, { ...literal, key, source: label });
      distinct += 1;
    }
    literalsBySource.set(label, distinct);
  }

  const dynamicFindings = [];
  const incomplete = [];
  const measured = [];
  for (const candidate of candidates.values()) {
    const outcome = await measurePattern(candidate);
    const incompleteReason = incompleteRegexMeasurement(outcome);
    if (incompleteReason) {
      incomplete.push({ ...candidate, reason: incompleteReason });
      continue;
    }
    if (outcome.timedOut) {
      // Even a hang is judged as a ratio: it did not finish inside the deadline while the smaller
      // input finished in hangingSmall, so its ratio is at least the deadline over that cost.
      // Inconclusive timeouts were already recorded separately. Here the lower bound proves a finding.
      const pair = outcome.pair ?? SIZE_LADDER[0];
      const where = outcome.hangingShape ? `shape ${outcome.hangingShape} ` : "";
      const small = outcome.hangingSmall ?? null;
      const bound = WORKER_DEADLINE_MS / Math.max(small ?? 0, FLOOR_MS);
      dynamicFindings.push({
        key: candidate.key,
        source: candidate.source,
        pattern: candidate.literal,
        shape: outcome.hangingShape || "deadline",
        small,
        large: null,
        ratio: bound,
        reason: `${where}did not finish inside ${WORKER_DEADLINE_MS} ms at ${pair.small} -> ${pair.large} characters after ${formatMs(small)} at ${pair.small} characters, so its ratio is at least ${bound.toFixed(1)}`,
      });
      continue;
    }
    for (const row of outcome.rows) {
      if (verbose) measured.push({ pattern: candidate.literal, ...row });
      if (row.verdict !== "fail") continue;
      dynamicFindings.push({
        key: candidate.key,
        source: candidate.source,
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

  if (incomplete.length) {
    for (const item of incomplete) console.error(`  unchecked [${item.source}] ${item.literal}: ${item.reason}`);
    console.error(`check-runtime-regexes: ${incomplete.length} pattern(s) could not be checked. No passing verdict for the sweep.`);
    process.exitCode = 1;
    if (updateBaseline) return;
  }

  if (updateBaseline) {
    const previousNotes = new Map(
      [...(baseline.static ?? []), ...(baseline.dynamic ?? [])]
        .filter((entry) => typeof entry.note === "string" && entry.note.trim() && entry.note !== TODO_NOTE)
        .map((entry) => [entry.key, entry.note]),
    );
    const noteFor = (key) => previousNotes.get(key) ?? TODO_NOTE;
    const next = {
      _why: "Known super-linear regexes in the concatenated client runtime. A finding listed here is reported and does not fail the build; anything not listed fails it. Remove an entry once the pattern is fixed: a baselined finding that stops failing is reported as stale.",
      static: staticFindings.map((finding) => ({ key: finding.key, source: finding.source, pattern: finding.pattern, note: noteFor(finding.key) })),
      dynamic: dynamicFindings.map((finding) => ({
        key: finding.key,
        source: finding.source,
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
  const uncheckedKeys = new Set(incomplete.map((item) => item.key));
  const staleDynamic = baseline.dynamic.filter((entry) => !uncheckedKeys.has(entry.key) && !dynamicFindings.some((finding) => finding.key === entry.key));

  for (const { label, source } of sources) {
    console.log(`${label}: ${source.length} bytes, ${source.split("\n").length} lines, ${literalsBySource.get(label)} distinct regex literals`);
  }
  console.log(`step A (static, eslint-plugin-regexp): ${staticFindings.length} finding(s), ${staticFindings.length - newStatic.length} baselined, ${newStatic.length} new`);
  console.log(`step B (dynamic, ratio sweep): ${dynamicFindings.length} failing pattern(s), ${dynamicFindings.length - newDynamic.length} baselined, ${newDynamic.length} new`);

  for (const finding of staticFindings) {
    const known = staticKeys.has(finding.key);
    console.log(`  ${known ? "known" : "NEW  "} static  [${finding.source}] ${finding.pattern}`);
  }
  for (const finding of dynamicFindings) {
    const known = dynamicKeys.has(finding.key);
    const numbers = finding.ratio === null ? finding.reason : `${formatMs(finding.small)} -> ${formatMs(finding.large)} on ${finding.shape}, ratio ${finding.ratio.toFixed(1)}`;
    console.log(`  ${known ? "known" : "NEW  "} dynamic [${finding.source}] ${finding.pattern}  (${numbers})`);
  }
  for (const entry of staleStatic) console.log(`  stale static  ${entry.key} no longer reported, remove it from the baseline`);
  const unexplained = [...baseline.static, ...baseline.dynamic].filter((entry) => !entry.note || entry.note === TODO_NOTE);
  if (unexplained.length) {
    console.log(`  ${unexplained.length} baseline entr${unexplained.length === 1 ? "y has" : "ies have"} no note saying why it is known`);
  }
  for (const entry of staleDynamic) console.log(`  stale dynamic ${entry.key} no longer fails, remove it from the baseline`);

  if (verbose) {
    for (const row of measured) {
      console.log(`  measured ${row.pattern} ${row.label} ${formatMs(row.small)} -> ${formatMs(row.large)} ratio ${row.ratio === null ? "n/a" : row.ratio.toFixed(1)} ${row.verdict}`);
    }
  }

  if (newStatic.length || newDynamic.length) {
    console.error("");
    console.error(`check-runtime-regexes: ${newStatic.length + newDynamic.length} new super-linear finding(s).`);
    console.error("Fix the pattern, or record it in scripts/runtime-regex-baseline.json with a note saying why it is acceptable.");
    process.exit(1);
  }
  if (!incomplete.length) console.log("check-runtime-regexes: no new super-linear patterns.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
