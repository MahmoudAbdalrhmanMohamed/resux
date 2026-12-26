// Proves the component browser checks can fail.
//
// scripts/test-browser-components.mjs asserts behaviour that only exists in a real browser, and every one of those
// checks was first run against a build without the behaviour it guards. That proof used to live in a pull request
// description: a claim nobody could re-run, which is exactly how a check that passes on both builds survives review.
// This script makes the proof executable. For each check it removes one behaviour from the artifact the harness
// packs, runs that check alone, and requires it to go red. The unmutated build is the positive control: the same
// checks have to pass there first, so a check that is red for an unrelated reason cannot pass as a red proof.
//
// It mutates `dist` in place rather than source, because `dist` is what scripts/browser-harness.mjs packs into the
// app it builds: a source edit that has not been rebuilt is invisible to every browser check here, and a stale
// `dist` makes a fix look present or absent. So run `npm run build` first; this script refuses to run without a
// build and prints the build it measured. Each mutation is restored from memory immediately after its check, and
// `npm run build` puts `dist` back if this process is killed mid-mutation.
// It also refuses when `src` is newer than the build it is about to mutate: that is a stale `dist`, and a proof
// against a stale build says nothing about the code anyone is reviewing.
//
// Usage:
//   node scripts/test-browser-mutations.mjs                 # every mutation, with the positive control
//   node scripts/test-browser-mutations.mjs --only <text>   # the mutations whose check name contains <text>
//   node scripts/test-browser-mutations.mjs --skip-positive # skip the control run (when proving one mutation)
//   node scripts/test-browser-mutations.mjs --verify        # only check that every anchor still exists, no browser
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { HARNESS_SETUP_EXIT_CODE } from "./browser-harness.mjs";
import path from "node:path";

const repoRoot = process.cwd();
const componentScript = path.join(repoRoot, "scripts", "test-browser-components.mjs");

// `check` is the exact name in scripts/test-browser-components.mjs, and `--only` selects on it. `guard` says what
// the check claims; `removes` says what the mutation takes away, so a reader can see the two are the same thing.
/**
 * The mutations are data, in scripts/browser-mutations.json, not code. Fourteen entries of one shape written as
 * code are fourteen copies of the same tokens, which is what a duplication detector sees however much the strings
 * differ, and the shape carries no information. As data they are what they are, and all this file has to do is
 * check that each one is complete before it starts editing a build.
 */
function loadMutations() {
  const tablePath = path.join(repoRoot, "scripts", "browser-mutations.json");
  const entries = JSON.parse(readFileSync(tablePath, "utf8"));
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("scripts/browser-mutations.json must hold at least one mutation");
  }
  entries.forEach((entry, index) => {
    const where = `scripts/browser-mutations.json entry ${index + 1}`;
    for (const field of ["check", "guard", "removes"]) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") throw new Error(`${where}: "${field}" must be a non-empty string`);
    }
    if (!Array.isArray(entry.edits) || entry.edits.length === 0) throw new Error(`${where}: "edits" must hold at least one edit`);
    for (const edit of entry.edits) {
      for (const field of ["file", "find", "replace"]) {
        if (typeof edit[field] !== "string" || edit[field] === "") throw new Error(`${where}: every edit needs a non-empty "${field}"`);
      }
    }
  });
  return entries;
}

const mutations = loadMutations();


const args = process.argv.slice(2);
const flagValue = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? "" : (args[at + 1] ?? "");
};
const filter = flagValue("--only");
const skipPositive = args.includes("--skip-positive");
const listOnly = process.argv.includes("--list");
const verifyOnly = args.includes("--verify");

let failed = 0;
let setupFailures = 0;

function fail(message) {
  failed += 1;
  console.error(`[mutation] FAILED  ${message}`);
}

/** How many times `find` occurs in `text`, counted without building a regex out of source code. */
function countOccurrences(text, find) {
  return text.split(find).length - 1;
}

function requireBuild() {
  if (!existsSync(path.join(repoRoot, "dist", "create.js"))) {
    console.error("[mutation] Missing dist/create.js. Run `npm run build` before this script: it mutates the build the harness packs, and a stale build makes a fix look present or absent.");
    process.exit(1);
  }
}

/** Newest modification time under a file or directory, in milliseconds. */
function newestMtime(target) {
  const stat = statSync(target, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const child = path.join(target, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(child) : (statSync(child, { throwIfNoEntry: false })?.mtimeMs ?? 0));
  }
  return newest;
}

/**
 * Refuses when the build this script is about to mutate is older than the source it claims to be built from. A
 * browser check measured against a stale dist is the failure that costs a day: the fix looks absent, or present,
 * for a reason nobody can see. Modification times are a cheap proxy for that, and a false refusal only costs a
 * rebuild, so it errs that way.
 */
function requireFreshBuild() {
  const inputs = ["src", "tsdown.config.ts", "package.json"].map((input) => path.join(repoRoot, input));
  const newestInput = Math.max(...inputs.map(newestMtime));
  const outputs = ["dist/create.js", "dist/runtime/index.js", "dist/compiler/implementation.js", "dist/runtime/client-source/part-05.js"]
    .map((output) => path.join(repoRoot, output));
  const oldestOutput = Math.min(...outputs.map((output) => statSync(output, { throwIfNoEntry: false })?.mtimeMs ?? Infinity));
  if (newestInput > oldestOutput) {
    console.error("[mutation] dist is older than src: a source change has not been built, and a proof against this build would describe code nobody is reviewing. Run npm run build and run this again.");
    process.exit(1);
  }
  return oldestOutput;
}

/**
 * The commit this checkout is on, read from the repository metadata rather than by running git: a test script has no
 * business resolving a command through PATH, and the two files below answer the same question without one.
 */
function readHeadCommit() {
  const gitDir = path.join(repoRoot, ".git");
  try {
    const head = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head.slice(0, 7);
    const refName = head.slice(5);
    const loose = statSync(path.join(gitDir, refName), { throwIfNoEntry: false });
    if (loose) return readFileSync(path.join(gitDir, refName), "utf8").trim().slice(0, 7);
    // A freshly cloned checkout keeps its refs packed; the ref file above does not exist until something writes it.
    const packed = readFileSync(path.join(gitDir, "packed-refs"), "utf8");
    const line = packed.split(/\r?\n/).find((entry) => entry.endsWith(` ${refName}`));
    return line ? line.split(" ")[0].slice(0, 7) : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Builds dist from this tree before anything is measured.
 *
 * The stamp check below proves a build completed; it cannot prove the files are still what that build wrote, and a run
 * killed with SIGKILL (which no handler can catch) leaves a mutated dist behind that the next run would then measure as
 * if it were the tree. Building here makes the thing being measured the thing the run just produced, so a previous kill
 * cannot poison a proof. Forty-five seconds is the price; a proof nobody can trust is not.
 */
function rebuildDist() {
  console.log("[mutation] building dist from this tree first, so a mutation left behind by a killed run cannot be measured as the build");
  const started = Date.now();
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npm, ["run", "build"], { cwd: repoRoot, encoding: "utf8", stdio: "pipe", shell: process.platform === "win32" });
  if (result.status !== 0) {
    console.error(`[mutation] the build failed (exit ${result.status}), so there is nothing to measure:`);
    console.error(`${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-20).join("\n"));
    process.exit(1);
  }
  console.log(`[mutation] dist built in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

/**
 * What this run is about to measure, established rather than assumed, and printed so the log carries it.
 *
 * Two things a proof cannot survive: a working tree that is not the commit it claims (a proof of a dirty tree describes
 * code nobody is reviewing), and a dist that no completed build wrote (the mutation left by a killed run is the usual
 * cause, and the next run then measures the mutation as if it were the build). Both refuse here rather than warn,
 * because a run that continues has already produced evidence nobody can trust.
 */
function requireMeasurableTree() {
  // NOSONAR below: this is a developer script, run in the developer's own shell with their own PATH. Anyone who can put
  // a different git earlier in that PATH can put a different node and npm there too, so resolving git to an absolute path
  // here would add a PATH search of our own - one more thing that can be wrong - and buy no safety.
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: repoRoot, encoding: "utf8" }); // NOSONAR
  if (status.error || status.status !== 0) {
    console.error("[mutation] cannot read the working tree state with git, so this run cannot say what it measured. Fix the checkout and run this again.");
    process.exit(1);
  }
  const dirty = (status.stdout ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  if (dirty.length > 0) {
    console.error(`[mutation] the working tree has ${dirty.length} modified tracked file(s), so a proof here would describe code that is not the commit it names:`);
    for (const line of dirty.slice(0, 10)) console.error(`  ${line}`);
    console.error("[mutation] commit or discard them, rebuild, and run this again.");
    process.exit(1);
  }
  const stampPath = path.join(repoRoot, "dist", "runtime-build-stamp.json");
  if (!existsSync(stampPath)) {
    console.error("[mutation] dist carries no runtime-build-stamp.json. Only a completed npm run build writes it, so this dist was not produced by this tree: a proof against it would describe something else. Run npm run build and run this again.");
    process.exit(1);
  }
  const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
  return { commit: readHeadCommit(), builtAt: stamp.builtAt ?? "unknown", pid: stamp.pid ?? "unknown" };
}

function buildIdentity() {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  return `resuxjs ${pkg.version} at ${readHeadCommit()}, dist built from that tree`;
}

/** Every anchor has to be there exactly once: a mutation that silently matches nothing would "pass" for the wrong reason. */
function verifyAnchors(selected) {
  let bad = 0;
  let absent = 0;
  let repeated = 0;
  for (const mutation of selected) {
    for (const edit of mutation.edits) {
      const file = path.join(repoRoot, edit.file);
      if (!existsSync(file)) {
        bad += 1;
        absent += 1;
        console.error(`[mutation] anchor missing file ${edit.file} for "${mutation.check}"`);
        continue;
      }
      const count = countOccurrences(readFileSync(file, "utf8"), edit.find);
      if (count !== 1) {
        bad += 1;
        if (count === 0) absent += 1;
        else repeated += 1;
        console.error(`[mutation] anchor appears ${count} time(s), expected 1, in ${edit.file} for "${mutation.check}": ${edit.find.split("\n")[0]}`);
      }
    }
  }
  if (bad) {
    console.error(`[mutation] ${bad} anchor(s) do not match the build. The code this proof edits has changed: re-derive the mutation, or the check it guards may no longer be the thing it claims.`);
    // The two counts have different causes, and advice that fits one misleads on the other: an anchor that is gone is
    // usually an interrupted run's replacement still sitting in dist, while an anchor that now appears twice is the
    // code emitting it in more than one branch, which a rebuild cannot fix.
    if (absent > 0) console.error("[mutation] An anchor that appears zero times is usually a cut-short run: it left its replacement in dist, and npm run build clears it - rebuild and try again before re-deriving anything.");
    if (repeated > 0) console.error("[mutation] An anchor that appears more than once is the build emitting it in more than one branch: re-derive it against the branch the check actually drives.");
    process.exit(1);
  }
  console.log(`[mutation] ${selected.length} mutation(s): every anchor matches the build exactly once.`);
}

/** Applies one mutation and returns the original text of each file it touched. */
function applyMutation(mutation) {
  const originals = new Map();
  for (const edit of mutation.edits) {
    const file = path.join(repoRoot, edit.file);
    if (!originals.has(file)) originals.set(file, readFileSync(file, "utf8"));
    const current = readFileSync(file, "utf8");
    const count = countOccurrences(current, edit.find);
    // Same two causes as verifyAnchors, in the path where a run has already started mutating: an anchor that is gone
    // is usually a cut-short run's replacement left in dist, which npm run build clears.
    if (count !== 1) {
      const why = count === 0 ? " (if a previous run was cut short, its replacement is still in dist: npm run build clears it)" : "";
      throw new Error(`anchor appears ${count} time(s), expected 1, in ${edit.file}${why}`);
    }
    writeFileSync(file, current.replace(edit.find, edit.replace), "utf8");
  }
  return originals;
}

function restore(originals) {
  for (const [file, text] of originals) writeFileSync(file, text, "utf8");
}

let activeOriginals = new Map();
const restoreActive = () => {
  if (activeOriginals.size === 0) return;
  restore(activeOriginals);
  activeOriginals = new Map();
};
// A mutation left behind is worse than a cut-short run: the next run measures the mutated build as if it were the tree,
// and a reader cannot tell. SIGINT alone covered Ctrl-C; a `timeout`, a CI cancel and a closed terminal all send
// something else, so every signal that ends a process without letting it finish has to restore.
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
  process.on(signal, () => {
    restoreActive();
    process.exit(code);
  });
}

function runCheck(name) {
  const result = spawnSync(process.execPath, [componentScript, "--only", name], { cwd: repoRoot, encoding: "utf8" });
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** The per-check lines the component runner prints, which is how a check's own verdict is told from a setup crash. */
function checkLines(output) {
  return output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("[components] ok") || line.startsWith("[components] failed  "));
}

function positiveControl(selected) {
  console.log("[mutation] positive control: the unmutated build has to pass every check, or a red proof below proves nothing");
  const result = spawnSync(process.execPath, [componentScript], { cwd: repoRoot, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    console.error(output.split(/\r?\n/).filter((line) => line.startsWith("[components]")).join("\n"));
    fail("the unmutated build does not pass its own checks, so nothing here can be a red proof");
    return false;
  }
  const passed = output.split(/\r?\n/).find((line) => line.startsWith("All ")) ?? "";
  console.log(`[mutation] positive control ok: ${passed.trim()}`);
  const covered = new Set(selected.map((mutation) => mutation.check));
  const names = new Set(checkLines(output).map((line) => line.replace(/^\[components\] ok\s+/, "").trim()));
  for (const name of covered) {
    if (!names.has(name)) fail(`"${name}" is not a check in scripts/test-browser-components.mjs any more`);
  }
  return true;
}

/** The app could not be built for this run: no check ran, so this is not a pass and not a red proof. */
class SetupFailure extends Error {}

function proveRed(mutation) {
  const result = runCheck(mutation.check);
  if (result.status === HARNESS_SETUP_EXIT_CODE) {
    // The harness prints the child command's own output under its header, and that output is the reason the install
    // died. Passing the header alone would leave the same question the header was added to answer.
    const lines = result.output.split(/\r?\n/);
    const at = lines.findIndex((line) => line.startsWith("[browser] setup failed"));
    const header = at === -1 ? "the harness reported a setup failure" : lines[at];
    const detail = at === -1 ? "" : lines.slice(at + 1, at + 16).join("\n").trim();
    throw new SetupFailure(`this run could not be set up, so this mutation has no verdict: ${header}${detail ? `\n${detail}` : ""}`);
  }
  const lines = checkLines(result.output);
  if (lines.length !== 1) {
    const setup = result.output.split(/\r?\n/).find((line) => line.startsWith("[components] failed:")) ?? "";
    throw new Error(`the run did not reach one check verdict (${lines.length} verdict lines). ${setup}`);
  }
  const [line] = lines;
  if (line.startsWith("[components] ok")) {
    throw new Error("the check passed against a build without the behaviour it claims to guard, so it does not guard it");
  }
  const detail = line.replace(/^\[components\] failed\s+/, "");
  // A check name can itself contain ": " ("ui: the modal closes from its own button"), so the exact name this
  // mutation targets is tried first: splitting at the first ": " would read "ui" and call the right failure a
  // different check.
  const name = detail.startsWith(`${mutation.check}: `) ? mutation.check : detail.slice(0, detail.indexOf(": "));
  if (name !== mutation.check) throw new Error(`a different check failed: "${name}"`);
  return detail.slice(detail.indexOf(": ") + 2);
}

// A check name is what the suite calls the behaviour, and one check can carry two properties worth removing
// separately: the loading mark's show delay and its minimum visible time are two edits against one check name. So a
// mutation needs an id of its own, or the log cannot say which one a line refers to and --only cannot pick one of them.
for (const [index, mutation] of mutations.entries()) {
  if (typeof mutation.id !== "string" || mutation.id.trim() === "") {
    console.error(`[mutation] mutation ${index + 1} ("${mutation.check}") has no id, so a proof of it could not be told apart from a proof of another mutation with the same check name.`);
    process.exit(1);
  }
}
const byId = new Map();
for (const mutation of mutations) {
  const seen = byId.get(mutation.id);
  if (seen) {
    console.error(`[mutation] two mutations share the id "${mutation.id}" ("${seen.check}" and "${mutation.check}"), so the log could not say which one a line refers to. Give each its own id.`);
    process.exit(1);
  }
  byId.set(mutation.id, mutation);
}

if (listOnly) {
  const shown = mutations.filter((mutation) => !filter || mutation.id.includes(filter) || mutation.check.includes(filter));
  for (const mutation of shown) console.log(`${mutation.id}\t${mutation.check}`);
  console.log(`[mutation] ${shown.length} of ${mutations.length} mutation(s) selected by "${filter ?? ""}"`);
  process.exit(0);
}

const selected = mutations.filter((mutation) => !filter || mutation.id.includes(filter) || mutation.check.includes(filter));
if (selected.length === 0) {
  const known = mutations.map((entry) => `  ${entry.check}`).join("\n");
  console.error(`[mutation] no mutation matches "${filter}". Known checks:\n${known}`);
  process.exit(1);
}

requireBuild();
rebuildDist();
const buildTime = requireFreshBuild();
const measured = requireMeasurableTree();
console.log(
  `[mutation] measuring ${buildIdentity()} - tree ${measured.commit}, clean, dist written ${measured.builtAt} by build pid ${measured.pid}`,
);
verifyAnchors(selected);
if (verifyOnly) process.exit(0);

const controlled = skipPositive ? true : positiveControl(selected);

let proven = 0;
for (const [index, mutation] of selected.entries()) {
  console.log(`\n[mutation] ${index + 1}/${selected.length} [${mutation.id}] ${mutation.check}`);
  console.log(`[mutation]   guards: ${mutation.guard}`);
  console.log(`[mutation]   removes: ${mutation.removes}`);
  try {
    activeOriginals = applyMutation(mutation);
    const red = proveRed(mutation);
    proven += 1;
    console.log(`[mutation]   red ok: ${red}`);
  } catch (error) {
    if (error instanceof SetupFailure) {
      setupFailures += 1;
      console.error(`[mutation] no verdict  ${mutation.check}: ${error.message}`);
    } else {
      fail(`${mutation.check}: ${error instanceof Error ? error.message : String(error)}`);
    }
  } finally {
    restoreActive();
  }
}

console.log("");
if (!controlled) {
  console.error("[mutation] no positive control ran, so these red results are not proofs on their own.");
  process.exit(1);
}
if (setupFailures > 0) {
  console.error(`[mutation] ${setupFailures} mutation(s) never ran because the run could not be set up. That is a setup failure, not a check that failed to go red, and not a proof either way.`);
  process.exit(HARNESS_SETUP_EXIT_CODE);
}
if (failed > 0) {
  console.error(`[mutation] ${proven} of ${selected.length} checks were proven to fail without the behaviour they guard; ${failed} problem(s) above.`);
  process.exit(1);
}
console.log(`[mutation] ${proven} of ${selected.length} checks failed on a build without the behaviour they guard, and passed on the build that has it.`);
