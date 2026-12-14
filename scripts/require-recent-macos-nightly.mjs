#!/usr/bin/env node
/**
 * Refuse a release when macOS portability has not passed on main recently.
 *
 * macOS runs nightly rather than on every pull request (see .github/workflows/macos-portability.yml), so a macOS break
 * no longer blocks a merge. It still blocks a release: this exits non-zero unless the newest successful run of that
 * workflow on main finished inside the window, so a red nightly cannot reach a tag.
 *
 * Usage:
 *   node scripts/require-recent-macos-nightly.mjs [--workflow macos-portability.yml] [--window-days 7] [--now ISO]
 *
 * Reads the runs through `gh api`, which the workflow provides. --now exists so the decision can be tested without
 * waiting seven days.
 */
import { execFileSync } from "node:child_process";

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

function main() {
  const workflow = argument("workflow", DEFAULT_WORKFLOW);
  const windowDays = Number(argument("window-days", DEFAULT_WINDOW_DAYS));
  const nowArgument = argument("now", "");
  const now = nowArgument ? Date.parse(nowArgument) : Date.now();
  const repository = process.env.GITHUB_REPOSITORY ?? execFileSync("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { encoding: "utf8" }).trim();
  let payload;
  try {
    payload = execFileSync(
      "gh",
      ["api", `repos/${repository}/actions/workflows/${workflow}/runs?branch=main&status=success&per_page=1`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    // A workflow that has never run on main answers 404, and the raw gh message for that says nothing a reader can act
    // on. Either way the release stops, which is the point; the message is what makes it fixable.
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new Error(`Could not read ${workflow} runs on main from GitHub (${detail}). Dispatch the nightly once and re-run the release.`);
  }
  console.log(assertRecentMacosRun(JSON.parse(payload).workflow_runs, { workflow, windowDays, now }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
