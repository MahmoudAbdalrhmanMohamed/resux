#!/usr/bin/env node
// Runs the test suite in chunks and records the result in one file per run.
//
// Two failures this script exists to prevent, both of which look like a pass:
//
// 1. A run that silently loses test files. The chunks are built from a fresh listing of tests/, and the listing is
//    compared with the chunks before anything runs, so a file that fell out of the split stops the run instead of
//    quietly shrinking it.
// 2. A run that silently loses tests. Vitest exits 0 for a suite that is smaller than it should be, so the per-file
//    test counts are summed and compared with a recorded total. A total below the record fails the run.
//
// And one that is worse than either, because it is invisible: a results file left over from an earlier run reads
// exactly like a pass. So the results file is never inherited. Any existing one is moved aside with its own name
// first, and every line of the new one carries the run id, so a reader can tell which run they are looking at.
//
// Configuration is by environment variable, all optional:
//   RX_REPO      repository root to run in (default: the current directory)
//   RX_CHUNKS    number of chunks (default: 5)
//   RX_RESULT    results file, relative to RX_REPO (default: .suite-chunks/results.txt)
//   RX_LOG_DIR   where per-chunk logs go (default: the results file's directory)
//   RX_EXPECTED  file holding the expected test total (default: .suite-chunks/expected-tests.txt if it exists)
//   RX_TESTS     directory holding the tests (default: tests)
//   RX_VITEST    the command that runs vitest, or a .js/.mjs entry point run through node (default:
//                node_modules/vitest/vitest.mjs, falling back to npx when vitest is not installed locally)
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { resolveVitestCommand } from "./lib/resolve-vitest.mjs";

const repo = path.resolve(process.env.RX_REPO ?? process.cwd());
const resultsFile = path.resolve(repo, process.env.RX_RESULT ?? path.join(".suite-chunks", "results.txt"));
const logDir = path.resolve(repo, process.env.RX_LOG_DIR ?? path.dirname(resultsFile));
const testsRoot = path.resolve(repo, process.env.RX_TESTS ?? "tests");
const chunkCount = Math.max(1, Number(process.env.RX_CHUNKS ?? 5));
const vitest = resolveVitestCommand({ repo });
const expectedFile = process.env.RX_EXPECTED
  ? path.resolve(repo, process.env.RX_EXPECTED)
  : path.join(path.dirname(resultsFile), "expected-tests.txt");
const runId = `${new Date().toISOString().replace(/[-:.]/g, "")}-${process.pid}`;

// Orders paths by UTF-16 code unit. A bare .sort() does the same thing but reads as alphabetical, which it is not;
// naming the comparator says which order the listing and the coverage check are relying on.
function compareCodeUnits(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

mkdirSync(logDir, { recursive: true });

function say(line) {
  const text = `run ${runId}: ${line}`;
  appendFileSync(resultsFile, `${text}\n`);
  process.stdout.write(`${text}\n`);
}

function fail(line) {
  say(line);
  say("FAILED");
  process.exit(1);
}

// Never inherit a results file: a stale one reads like a pass.
if (existsSync(resultsFile)) {
  const stale = `${resultsFile}.stale-${runId}`;
  renameSync(resultsFile, stale);
  process.stdout.write(`moved the previous results file aside: ${stale}\n`);
}
writeFileSync(resultsFile, "");
say(`started ${new Date().toISOString()} in ${repo}`);

function collectTestFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      found.push(path.relative(repo, full).split(path.sep).join("/"));
    }
  }
  return found.sort(compareCodeUnits);
}

const allFiles = collectTestFiles(testsRoot);
if (allFiles.length === 0) {
  fail(`no test files under ${testsRoot}`);
}

const chunks = Array.from({ length: chunkCount }, () => []);
allFiles.forEach((file, index) => {
  chunks[index % chunkCount].push(file);
});

// Coverage: every file that exists is in exactly one chunk.
const recombined = chunks.flat().sort(compareCodeUnits);
if (recombined.length !== allFiles.length || recombined.some((file, index) => file !== allFiles[index])) {
  fail(`COVERAGE MISMATCH files=${allFiles.length} chunks=${recombined.length}`);
}
say(`coverage ok: ${allFiles.length} test files in ${chunkCount} chunks`);

let chunkIndex = 0;
let failedChunks = 0;
for (const files of chunks) {
  chunkIndex += 1;
  if (files.length === 0) {
    say(`chunk${chunkIndex} empty`);
    continue;
  }
  const logFile = path.join(logDir, `chunk-${chunkIndex}.log`);
  const run = spawnSync(vitest.command, [...vitest.args, "run", ...files], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const spawnError = run.error ? `\n${run.error.message}\n` : "";
  writeFileSync(logFile, `${run.stdout ?? ""}${run.stderr ?? ""}${spawnError}`);
  if (run.error) {
    // A command that cannot be started is not a chunk that failed; it is a run that never happened, and it is worth
    // saying so in those words rather than recording an exit status the process never had.
    failedChunks += 1;
    say(`chunk${chunkIndex} could not run: ${run.error.message} files=${files.length}`);
    continue;
  }
  if (run.status !== 0) {
    failedChunks += 1;
  }
  say(`chunk${chunkIndex} exit=${run.status ?? "null"} files=${files.length}`);
}

// A suite that lost tests still exits 0 and reports a smaller total.
let total = 0;
for (let index = 1; index <= chunkIndex; index += 1) {
  const logFile = path.join(logDir, `chunk-${index}.log`);
  if (!existsSync(logFile)) {
    continue;
  }
  const text = readFileSync(logFile, "utf8").replace(/\u001b\[[0-9;]*m/g, "");
  for (const match of text.matchAll(/tests\/\S+\.test\.ts \((\d+) tests?\)/g)) {
    total += Number(match[1]);
  }
}
say(`tests counted: ${total}`);

if (existsSync(expectedFile)) {
  const expected = Number(readFileSync(expectedFile, "utf8").replace(/\s+/g, ""));
  if (Number.isFinite(expected) && total < expected) {
    fail(`SHORT RUN: counted ${total}, expected at least ${expected}`);
  }
  if (Number.isFinite(expected) && total > expected) {
    say(`note: counted ${total}, more than the recorded ${expected}; update ${path.relative(repo, expectedFile)} if the tests are new`);
  }
}

if (failedChunks > 0) {
  fail(`${failedChunks} chunk(s) exited non-zero`);
}

say("done");
