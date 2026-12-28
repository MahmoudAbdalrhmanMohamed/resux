#!/usr/bin/env node
/**
 * Decide whether a release may go out given what the macOS nightly last reported on main.
 *
 * macOS runs nightly rather than on every pull request (see .github/workflows/macos-portability.yml), so a macOS break
 * no longer blocks a merge. It still blocks a release, on either of two states: the newest run that concluded finished
 * red, or it finished green more than a week ago, which is what a nightly that has stopped reporting looks like. A
 * nightly that never got a runner, or that has not finished, is not evidence about macOS and does not stop a tag.
 *
 * The decision reads the newest ten runs in the order the API returns them and counts what they are. The only date
 * arithmetic is one bound: the age of the newest green, against seven days. Everything else is the classification,
 * because the ways this check has been wrong came out of comparing dates rather than out of reading a conclusion: a
 * release during the nightly's own window, a cancelled run read as broken, an undated record dropped so an older green
 * decided instead. The bound is not a window on when the nightly should have run: the observed delay on a scheduled run
 * is hours, and seven days is far above it, so a late cron never stops a release and a dead one always does.
 *
 * Usage:
 *   GITHUB_REPOSITORY=owner/repo GITHUB_TOKEN=... node scripts/require-recent-macos-nightly.mjs [--workflow macos-portability.yml]
 */

export const DEFAULT_WORKFLOW = "macos-portability.yml";
export const MAX_RUNS = 10;

/** How old the newest green may be before the nightly counts as stopped rather than late. */
export const MAX_GREEN_AGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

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

/**
 * What one run is. "failed" is the only state that carries evidence about macOS: it concluded, it was not green, and
 * either steps ran or a runner was assigned and the run stopped before its first step. "provisioning" is the narrower
 * case the job record proves - zero steps and no runner - where nothing about this code was ever executed. A run with
 * no conclusion has not finished, and neither it nor a provisioning run is a statement about this code.
 */
export function classifyRun(run) {
  const conclusion = run?.conclusion == null ? "" : String(run.conclusion);
  const status = run?.status == null ? "" : String(run.status);
  if (conclusion === "" || (status !== "" && status !== "completed")) return "unfinished";
  if (conclusion === "success") return "green";
  // Zero steps is not on its own a runner that never came: a job can hold a runner and be cancelled before its first
  // step, which is a run this code touched. Provisioning needs both facts, and both come from the job record - zero
  // steps AND no runner assigned. GitHub writes "failure" on a run whose only job was cancelled before a step ran - on
  // 28 Dec 2026 three macOS runs read that way - so keying this on the conclusion alone turned a starved runner pool
  // into evidence that macOS was broken. An unknown runner field is not "no runner": the gate cannot claim what it did
  // not read, so the run falls to failed.
  if (run?.job_steps === 0 && run?.job_runner_assigned === false) return "provisioning";
  return "failed";
}

const runId = (run) => `#${run?.id ?? "unknown"}`;
const conclusionOf = (run) => String(run?.conclusion ?? "no conclusion");

/**
 * A date in plain words, for the log only. Nothing is decided from it. A record whose date cannot be read is printed as
 * it arrived rather than dropped, because the age of the newest green is the one signal that a nightly has quietly
 * stopped running: GitHub disables a scheduled workflow in a public repository after sixty days without activity, and
 * the file stays in place looking healthy.
 */
export function plainDate(run) {
  const raw = run?.updated_at ?? run?.created_at;
  if (typeof raw !== "string" || !raw.trim()) return "an unrecorded date";
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw.trim();
  return new Date(parsed).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * When the run happened, or null when the payload carries no date this can read. An unreadable date is not an old one:
 * it is printed as it arrived and the gate decides nothing from it.
 */
export function runInstant(run) {
  const raw = run?.updated_at ?? run?.created_at;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** How old the run is, in whole days, or null when that cannot be computed. */
export function ageInDays(run, now) {
  const instant = runInstant(run);
  if (instant === null || !Number.isFinite(now)) return null;
  return Math.max(0, Math.floor((now - instant) / DAY_MS));
}

/** The age of the newest green, for the log line that says how verified macOS is. */
function agePhrase(run, now) {
  const days = ageInDays(run, now);
  if (days === null) return "";
  return days === 1 ? " (1 day old)" : ` (${days} days old)`;
}

/**
 * Why a green that is too old stops the release. The nightly is the only thing that puts this code on macOS, so a
 * report older than a week is a report about code that has since moved, and a gate that passed it would be claiming a
 * check that stopped running.
 */
function staleMessage(workflow, run, days) {
  return "The newest concluded " + workflow + " run on main, " + runId(run) + ', finished "'
    + conclusionOf(run) + '" on ' + plainDate(run) + ", " + (days === 1 ? "1 day" : days + " days")
    + " ago. The nightly has stopped reporting, so the newest evidence about macOS is older than "
    + MAX_GREEN_AGE_DAYS + " days and the release cannot treat it as a pass. Dispatch the nightly and re-run the release.";
}

/**
 * Why the release stops, in the terms of the state that stopped it. Only a failure that concluded is evidence macOS is
 * broken: a cancellation is not, whether it had run steps or the gate could not read them, and saying otherwise would
 * claim more than the payload does.
 */
function refusalMessage(workflow, run) {
  const conclusion = conclusionOf(run);
  const head = "The newest concluded " + workflow + " run on main, " + runId(run) + ', finished "' + conclusion + '" on ' + plainDate(run) + ".";
  const tail = " Dispatch the nightly and re-run the release.";
  if (conclusion === "cancelled") {
    const steps = run?.job_steps;
    if (typeof steps === "number" && Number.isFinite(steps)) {
      return head + " It was cancelled after " + steps + " steps had run, so it is not green and the gate cannot treat it as a pass." + tail;
    }
    return head + " It was cancelled and its steps could not be read, so the gate cannot tell whether macOS ran at all, and it cannot treat the run as a pass." + tail;
  }
  if (conclusion === "failure" || conclusion === "timed_out") {
    const step = typeof run?.job_failing_step === "string" && run.job_failing_step.trim() ? run.job_failing_step.trim() : "";
    const where = step ? ` The step that failed is "${step}".` : "";
    return head + where + " That is evidence macOS is broken, so the release stops. Fix macOS, or dispatch the nightly once it is fixed, and re-run the release.";
  }
  // Anything else concluded without getting as far as running the portability steps: a workflow that failed to start is
  // the runner side, not macOS, so the refusal says that instead of pointing at the wrong thing.
  return head + " That is the workflow failing to start rather than macOS failing: a run that ends " + JSON.stringify(conclusion) + " never got as far as running the portability steps, so it says nothing about macOS itself, but the check did not run and the release cannot treat it as a pass." + tail;
}

function countLabel(count, singular) {
  const plural = singular + "s";
  return count + " " + (count === 1 ? singular : plural);
}

/**
 * The whole decision, pure, so a test can drive every state with a payload instead of a live API. The newest ten runs
 * arrive newest first. The newest run that concluded decides: a failure refuses, a green passes, and runs that have not
 * concluded or never got a runner are counted but decide nothing. No window, no threshold, no date arithmetic.
 */
export function decideReleaseGate(runs, { workflow = DEFAULT_WORKFLOW, maxRuns = MAX_RUNS, now = Date.now() } = {}) {
  const ordered = (Array.isArray(runs) ? runs : []).filter((run) => run && typeof run === "object").slice(0, maxRuns);
  const counts = { green: 0, provisioning: 0, unfinished: 0 };
  const concluded = [];

  for (const run of ordered) {
    const state = classifyRun(run);
    if (state === "green") {
      counts.green += 1;
      concluded.push({ run, state });
    } else if (state === "failed") {
      concluded.push({ run, state });
    } else {
      counts[state] += 1;
    }
  }

  const newestConcluded = concluded[0];
  if (newestConcluded && newestConcluded.state === "failed") {
    return { proceed: false, message: refusalMessage(workflow, newestConcluded.run) };
  }

  if (ordered.length === 0) {
    return {
      proceed: true,
      message: `The release proceeds: no ${workflow} run on main has been recorded.`,
      warning: `No ${workflow} run on main has ever been recorded, so macOS is unverified and the release proceeds anyway. Dispatch the nightly once so the next release has something to check.`,
    };
  }

  const newestGreen = concluded.find((entry) => entry.state === "green");
  const newestGreenInstant = newestGreen ? runInstant(newestGreen.run) : null;
  if (newestGreenInstant !== null && Number.isFinite(now) && now - newestGreenInstant > MAX_GREEN_AGE_DAYS * DAY_MS) {
    return { proceed: false, message: staleMessage(workflow, newestGreen.run, ageInDays(newestGreen.run, now)) };
  }
  const greenAge = newestGreen ? `the newest green is from ${plainDate(newestGreen.run)}${agePhrase(newestGreen.run, now)}` : "no run in that set was green";
  const failures = concluded.filter((entry) => entry.state === "failed").map((entry) => entry.run);
  const evidence = `${countLabel(counts.green, "green run")}, ${countLabel(failures.length, "failed run")}, ${countLabel(counts.provisioning, "cancellation")} before a runner was assigned, ${countLabel(counts.unfinished, "run")} still unfinished`;
  let below = "";
  if (failures.length > 0) {
    const named = failures.map((run) => `${runId(run)} on ${plainDate(run)}`).join(", ");
    const one = failures.length === 1;
    below = ` The ${countLabel(failures.length, "failed run")} ${one ? "sits" : "sit"} below that green (${named}), so ${one ? "it does" : "they do"} not block this release.`;
  }
  // A run that concluded without a step ever running is no evidence either way, and the release says so rather than
  // letting the counts imply macOS was checked: on 28 Dec 2026 three macOS runs ended that way and the release went out
  // with macOS untested, which the release notes have to be able to say.
  const newest = ordered[0];
  const untested = newest && classifyRun(newest) === "provisioning"
    ? ` The newest run, ${runId(newest)}, concluded "${conclusionOf(newest)}" with no step recorded: no runner was ever assigned, so macOS was not tested for this release.`
    : "";
  return {
    proceed: true,
    message: `The release proceeds on the newest ${countLabel(ordered.length, "run")} of ${workflow} on main: ${evidence}. ${greenAge[0].toUpperCase()}${greenAge.slice(1)}.${untested}`,
    warning: `macOS is only as verified as those runs: ${evidence}, and ${greenAge}.${below}${untested} That is not proof macOS is green, it is proof that no run in that set failed more recently than a green one.`,
  };
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

/** The newest runs of `workflow` on main, in the order the API returns them. Separated so a test can fake the fetch. */
export async function readRecentRuns({ workflow, repository, token, maxRuns = MAX_RUNS, fetchImpl = fetch }) {
  const url = new URL(`https://api.github.com/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs`);
  url.searchParams.set("branch", "main");
  url.searchParams.set("per_page", String(maxRuns));
  const payload = await readJson(url, token, fetchImpl);
  return Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
}

/**
 * What a run's jobs recorded: how many steps ran, whether a runner was ever assigned, and which step failed.
 *
 * `steps: null` means the list could not be read, which is not the same as zero: an unreadable list counts against the
 * release rather than being explained away as provisioning. A cancelled job that recorded no steps and named no runner
 * is the runner pool, not macOS - the job record is the only place that says so, because the run's own conclusion can
 * read "failure" for exactly that case.
 */
export async function readRunEvidence({ repository, runId: id, token, fetchImpl = fetch }) {
  const url = new URL(`https://api.github.com/repos/${repository}/actions/runs/${encodeURIComponent(String(id))}/jobs`);
  url.searchParams.set("per_page", "100");
  const payload = await readJson(url, token, fetchImpl);
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  if (jobs.length === 0) return { steps: null, runnerAssigned: false, failingStep: null };
  const steps = jobs.reduce((total, job) => total + (Array.isArray(job?.steps) ? job.steps.length : 0), 0);
  const runnerAssigned = jobs.some((job) => typeof job?.runner_name === "string" && job.runner_name.trim() !== "");
  const failedStep = jobs
    .flatMap((job) => (Array.isArray(job?.steps) ? job.steps : []))
    .find((step) => String(step?.conclusion ?? "") === "failure" || String(step?.conclusion ?? "") === "timed_out");
  return { steps, runnerAssigned, failingStep: failedStep?.name ?? null };
}

/** The step count alone, kept for the callers and tests that only need the number. */
export async function readRunSteps(options) {
  const evidence = await readRunEvidence(options);
  return evidence.steps;
}

async function readJson(url, token, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "resux-release-gate",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered HTTP ${response.status} for ${url.pathname}`);
  }
  return response.json();
}

async function main() {
  const workflow = argument("workflow", DEFAULT_WORKFLOW);
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  checkGateInputs({ repository, workflow, token });

  let runs;
  try {
    runs = await readRecentRuns({ workflow, repository, token });
  } catch (error) {
    // A gate that cannot read its own evidence has not passed, and saying so is the point: this refusal is about the
    // check failing, not about macOS.
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    console.error(`Could not read ${workflow} runs on main from GitHub (${detail}). Dispatch the nightly once and re-run the release.`);
    return 1;
  }

  const annotated = [];
  for (const run of runs) {
    const conclusion = String(run?.conclusion ?? "");
    const concluded = conclusion !== "" && conclusion !== "success";
    if (!concluded || run?.id == null) {
      annotated.push(run);
      continue;
    }
    // Every concluded non-green run is asked what its jobs recorded, because the run's own conclusion cannot tell a
    // runner that was never assigned from a step that failed: both arrive as "failure".
    try {
      const evidence = await readRunEvidence({ repository, runId: run.id, token });
      annotated.push({ ...run, job_steps: evidence.steps, job_runner_assigned: evidence.runnerAssigned, job_failing_step: evidence.failingStep });
    } catch {
      // Unknown step count is not zero steps: the run counts as failed rather than being explained away.
      annotated.push(run);
    }
  }

  const decision = decideReleaseGate(annotated, { workflow });
  if (decision.warning) {
    console.error(`::warning::${decision.warning}`);
  }
  console.log(decision.message);
  return decision.proceed ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
