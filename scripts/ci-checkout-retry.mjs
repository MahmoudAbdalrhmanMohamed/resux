#!/usr/bin/env node
// A second attempt at the checkout, with backoff, for the runs where the first one could not reach github.com.
//
// On 18 Dec 2026 two otherwise-clean heads went red before any check ran: the checkout step failed with "Failed to
// connect to github.com port 443 after 5 ms" and git exit 128, which is the runner's network not being up yet rather
// than anything about the commit. The token cannot re-run a job, so each of those reds cost a fresh commit to clear.
//
// The workflow runs actions/checkout first and only calls this when that failed, so the common path is unchanged: this
// script exits immediately when the workspace already carries a clone. When it does not, it clones the same commit
// actions/checkout would have, retrying a bounded number of times with backoff, and exits nonzero with the last failure
// when every attempt fails. Nothing here swallows a genuine failure: a repository that does not exist, a ref that is
// not there, or a network that never comes up all end in a non-zero exit and the git output on stderr.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
function option(name, fallback) {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
}

const target = path.resolve(option("path", "."));
const attempts = Number(option("attempts", "3"));
const baseDelayMs = Number(option("base-delay-ms", "2000"));
const repository = option("repository", process.env.GITHUB_REPOSITORY ?? "");
const ref = option("ref", process.env.GITHUB_SHA ?? "");

if (!repository || !ref) {
  console.error("[checkout-retry] a repository and a ref are required; refusing to guess which commit to fetch.");
  process.exit(1);
}
if (!Number.isInteger(attempts) || attempts < 1) {
  console.error(`[checkout-retry] --attempts must be a positive integer, got ${option("attempts", "")}`);
  process.exit(1);
}

// The happy path: actions/checkout already put the repository here, so there is nothing to retry.
if (existsSync(path.join(target, ".git"))) {
  console.log("[checkout-retry] the workspace already carries a clone; nothing to do.");
  process.exit(0);
}

// A portable synchronous wait: the retry happens on the process's own thread, and `sleep` is not a binary on every
// runner the workflow uses.
function sleep(milliseconds) {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    // Waiting, not working.
  }
}

// Where git is on the runners this runs on. The executable comes from a fixed list rather than a PATH lookup: a PATH
// lookup is what makes a spawn of a bare name trust whatever directories the environment happens to carry, and this
// step runs before the checkout, so it is the one place in the job with no repository to trust yet.
const GIT_CANDIDATES = [
  "/usr/bin/git", // the ubuntu and macOS runners
  "/usr/local/bin/git", // the macOS Intel runner
  "/opt/homebrew/bin/git", // the macOS arm runner
  String.raw`C:\Program Files\Git\cmd\git.exe`, // the windows runner
];

function resolveGit() {
  const explicit = option("git", "");
  if (explicit) {
    if (!existsSync(explicit)) fail(`--git ${explicit} does not exist.`);
    return explicit;
  }
  for (const candidate of GIT_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  fail(`no git found at any of: ${GIT_CANDIDATES.join(", ")}. Pass --git <path> to say where it is.`);
}

function git(gitArgs) {
  return spawnSync(gitPath, gitArgs, { cwd: target, encoding: "utf8" });
}

function fail(message) {
  console.error(`[checkout-retry] ${message}`);
  process.exit(1);
}

const gitPath = resolveGit();

const init = git(["init", "--quiet"]);
if (init.status !== 0) {
  fail(`git init failed in ${target}: ${(init.stderr ?? "").trim()}`);
}
git(["remote", "remove", "origin"]);
const remote = git(["remote", "add", "origin", `https://github.com/${repository}.git`]);
if (remote.status !== 0) {
  fail(`git remote add failed: ${(remote.stderr ?? "").trim()}`);
}

for (let attempt = 1; attempt <= attempts; attempt += 1) {
  // A shallow fetch of the exact commit actions/checkout would have taken. The ref is passed through so a branch, a tag
  // and the pull-request merge commit all work the same way.
  const fetch = git(["fetch", "--depth=1", "origin", ref]);
  if (fetch.status === 0) {
    const checkout = git(["checkout", "--quiet", "FETCH_HEAD"]);
    if (checkout.status !== 0) {
      fail(`the commit was fetched but could not be checked out: ${(checkout.stderr ?? "").trim()}`);
    }
    console.log(`[checkout-retry] fetched ${ref} on attempt ${attempt} of ${attempts}.`);
    process.exit(0);
  }
  const detail = (fetch.stderr ?? fetch.stdout ?? "").trim();
  if (attempt === attempts) {
    fail(`${attempts} attempts to fetch ${ref} from ${repository} all failed. Last output:\n${detail}`);
  }
  const delay = baseDelayMs * 2 ** (attempt - 1);
  console.error(`[checkout-retry] attempt ${attempt} of ${attempts} failed; retrying in ${delay}ms.\n${detail}`);
  sleep(delay);
}

// Not reachable while the loop above is intact: the last attempt exits through fail(). It is here so that a change to
// the loop's bounds cannot turn "never fetched" into a silent success.
fail(`every attempt to fetch ${ref} from ${repository} failed without a final verdict.`);
