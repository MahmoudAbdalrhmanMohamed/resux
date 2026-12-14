#!/usr/bin/env node
/**
 * Refuse a release when macOS portability has not passed on main recently.
 *
 * macOS runs nightly rather than on every pull request (see .github/workflows/macos-portability.yml), so a macOS break
 * no longer blocks a merge. It still blocks a release: this exits non-zero unless the newest successful run of that
 * workflow on main finished inside the window, so a red nightly cannot reach a tag.
 *
 * Usage:
 *   GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=... node scripts/require-recent-macos-nightly.mjs [--workflow macos-portability.yml] [--window-days 7] [--now ISO]
 *
 * The runs are read over the REST API with the workflow's own token, so the check needs no shell and no `gh` on the
 * runner. --now exists so the decision can be tested without waiting seven days.
 */

export const DEFAULT_WORKFLOW = "macos-portability.yml";
export const DEFAULT_WINDOW_DAYS = 7;

/**
 * Throws when the newest successful run is missing or too old. Pure, so the test can drive it with a payload rather
 * than a clock and a live API.
 */
export function assertRecentMacosRun(workflowRuns, { workflow = DEFAULT_WORKFLOW, windowDays = DEFAULT_WINDOW_DAYS, now = Date.now() } = {}) {
  const newest = Array.isArray(workflowRuns) ? workflowRuns[0] : undefined;
  if (!newest) {
    throw new Error(`No successful ${workflow} run on main has ever been recorded, and a release needs one.`);
  }
  const concludedAt = Date.parse(String(newest.updated_at ?? ""));
  if (!Number.isFinite(concludedAt)) {
    throw new Error(`The newest successful ${workflow} run on main has no readable updated_at, so its age cannot be checked.`);
  }
  const ageSeconds = Math.floor((now - concludedAt) / 1000);
  if (ageSeconds > windowDays * 86400) {
    throw new Error(`The last successful ${workflow} run on main finished ${ageSeconds}s ago, more than ${windowDays} days. Re-run it before publishing.`);
  }
  return `Last successful ${workflow} run on main finished ${new Date(concludedAt).toISOString()}.`;
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW_FILE_PATTERN = /^[A-Za-z0-9_.-]+\.ya?ml$/;

/**
 * Both inputs end up in the request URL, so they are checked against the shape GitHub actually uses instead of being
 * interpolated as they arrive. A test drives each refusal.
 */
export function checkGateInputs({ repository, workflow, token }) {
  if (!repository || !REPOSITORY_PATTERN.test(repository)) {
    throw new Error(`GITHUB_REPOSITORY must look like owner/repo, and it is "${repository ?? ""}".`);
  }
  if (!workflow || !WORKFLOW_FILE_PATTERN.test(workflow)) {
    throw new Error(`--workflow must be a workflow file name such as macos-portability.yml, and it is "${workflow}".`);
  }
  if (!token) {
    throw new Error("The macOS release gate needs GITHUB_TOKEN (or GH_TOKEN) in the environment, and neither is set.");
  }
}

/** The newest successful run of `workflow` on main, newest first. Separated so a test can hand in a fake fetch. */
export async function readRecentRuns({ workflow, repository, token, fetchImpl = fetch }) {
  const url = new URL(`https://api.github.com/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs`);
  url.searchParams.set("branch", "main");
  url.searchParams.set("status", "success");
  url.searchParams.set("per_page", "1");
  const response = await fetchImpl(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "resux-release-gate",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered HTTP ${response.status} for ${workflow} runs on main`);
  }
  const payload = await response.json();
  return Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
}

async function main() {
  const workflow = argument("workflow", DEFAULT_WORKFLOW);
  const windowDays = Number(argument("window-days", DEFAULT_WINDOW_DAYS));
  const nowArgument = argument("now", "");
  const settings = { workflow, windowDays, now: nowArgument ? Date.parse(nowArgument) : Date.now() };
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  checkGateInputs({ repository, workflow, token });
  let runs;
  try {
    runs = await readRecentRuns({ workflow, repository, token });
  } catch (error) {
    // A workflow that has never run on main answers 404, and the raw message for that says nothing a reader can act on.
    // Either way the release stops, which is the point; the message is what makes it fixable.
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new Error(`Could not read ${workflow} runs on main from GitHub (${detail}). Dispatch the nightly once and re-run the release.`);
  }
  console.log(assertRecentMacosRun(runs, settings));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
