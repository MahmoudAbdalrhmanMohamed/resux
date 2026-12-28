import { describe, expect, it } from "vitest";
import { MAX_RUNS, checkGateInputs, classifyRun, decideReleaseGate, plainDate, readRecentRuns, readRunEvidence, readRunSteps } from "../scripts/require-recent-macos-nightly.mjs";

// Four states, one test each, and a rule with no dates in it: the newest run that concluded decides. A failure there
// refuses; a green there passes; a run that never got a runner and a run that has not finished are counted and decide
// nothing. Every defect this check has had came out of date arithmetic, so there is none left to get wrong.
// A fixed clock. The gate now refuses a green older than a week, so a test that left `now` at the wall clock would pass
// on the day it was written and fail a week later. Every date below is read against this instant instead.
const NOW = Date.parse("2026-12-16T12:00:00Z");

const run = (conclusion: string | null, iso: string, extra: Record<string, unknown> = {}) => ({
  id: 1,
  conclusion,
  updated_at: iso,
  ...extra,
});

describe("the gate refuses when the newest concluded run failed", () => {
  it("refuses, naming the run, its conclusion and its date", () => {
    const decision = decideReleaseGate([run("failure", "2026-12-14T18:40:00Z", { id: 7 })], { now: NOW });
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/#7/);
    expect(decision.message).toMatch(/"failure"/);
    expect(decision.message).toMatch(/14 December 2026/);
  });

  it("refuses a failure that sits above every green, however many greens are below it", () => {
    const decision = decideReleaseGate([run("failure", "2026-12-14T18:40:00Z", { id: 8 }), run("success", "2026-12-13T03:00:00Z")], { now: NOW });
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/#8/);
  });

  it("refuses a cancellation that had steps recorded, without claiming macOS is broken", () => {
    const decision = decideReleaseGate([run("cancelled", "2026-12-14T18:40:00Z", { job_steps: 4 })], { now: NOW });
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/cancelled after 4 steps had run/);
    expect(decision.message).not.toMatch(/evidence macOS is broken/);
  });

  it("refuses a cancellation whose steps could not be read, and says only that the gate cannot tell", () => {
    expect(classifyRun({ conclusion: "cancelled", job_steps: null })).toBe("failed");
    const decision = decideReleaseGate([run("cancelled", "2026-12-14T18:40:00Z", { job_steps: null })], { now: NOW });
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/steps could not be read/);
    expect(decision.message).toMatch(/cannot tell whether macOS ran at all/);
    expect(decision.message).not.toMatch(/evidence macOS is broken/);
  });

  it("refuses a workflow that failed to start without calling it evidence about macOS", () => {
    const decision = decideReleaseGate([run("startup_failure", "2026-12-14T18:40:00Z", { id: 13 })], {});
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/failing to start rather than macOS failing/);
    expect(decision.message).toMatch(/startup_failure/);
    expect(decision.message).not.toMatch(/evidence macOS is broken/);
  });

  it("refuses a failure whose date cannot be read, and prints the date as it arrived", () => {
    const decision = decideReleaseGate([run("failure", "not a date", { id: 9 })], {});
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/not a date/);
  });
});

describe("the gate passes when a green landed above the failure", () => {
  it("passes, and says the failed run below the green does not block this release", () => {
    const decision = decideReleaseGate(
      [run("success", "2026-12-14T19:00:00Z", { id: 10 }), run("failure", "2026-12-14T03:00:00Z", { id: 11 })],
      // The fixtures are dated 14 December. Without a fixed now the gate reads the real clock, and once the fixtures are
      // older than its freshness window this case turns red on the calendar rather than on the gate: every assertion
      // below is unchanged, and it now says the same thing on any day.
      { now: NOW },
    );
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/The 1 failed run sits below that green \(#11 on 14 December 2026\)/);
  });

  it("counts every failure in the set, not just the newest, so the counts describe the set", () => {
    const decision = decideReleaseGate(
      [
        run("success", "2026-12-14T19:00:00Z", { id: 30 }),
        run("failure", "2026-12-14T03:00:00Z", { id: 31 }),
        run("failure", "2026-12-13T03:00:00Z", { id: 32 }),
        run("failure", "2026-12-12T03:00:00Z", { id: 33 }),
      ],
      { now: NOW },
    );
    expect(decision.proceed).toBe(true);
    expect(decision.message).toMatch(/newest 4 runs/);
    expect(decision.warning).toMatch(/1 green run, 3 failed runs, 0 cancellations/);
    expect(decision.warning).toMatch(/#31 on 14 December 2026, #32 on 13 December 2026, #33 on 12 December 2026/);
    expect(decision.warning).toMatch(/The 3 failed runs sit below that green/);
  });
});

describe("the gate refuses when the nightly has stopped reporting", () => {
  it("refuses a green older than seven days, naming the run, the date and its age", () => {
    const decision = decideReleaseGate([run("success", "2026-12-01T03:00:00Z", { id: 12 })], { now: NOW });
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/#12/);
    expect(decision.message).toMatch(/1 December 2026/);
    expect(decision.message).toMatch(/15 days ago/);
    expect(decision.message).toMatch(/Dispatch the nightly and re-run the release/);
  });

  it("refuses when the newest green is stale even though a run below it is unfinished", () => {
    const decision = decideReleaseGate(
      [run(null, "2026-12-16T09:00:00Z", { status: "in_progress" }), run("success", "2026-11-20T03:00:00Z", { id: 13 })],
      { now: NOW },
    );
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/#13/);
  });

  it("passes a green inside the seven days, and says how old it is", () => {
    const decision = decideReleaseGate([run("success", "2026-12-14T03:00:00Z")], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/2 days old/);
  });

  it("treats exactly seven days as inside the bound and an hour past it as outside", () => {
    const sevenDays = NOW - 7 * 24 * 60 * 60 * 1000;
    const at = decideReleaseGate([run("success", new Date(sevenDays).toISOString())], { now: NOW });
    expect(at.proceed).toBe(true);
    const past = decideReleaseGate([run("success", new Date(sevenDays - 60 * 60 * 1000).toISOString())], { now: NOW });
    expect(past.proceed).toBe(false);
    expect(past.message).toMatch(/7 days ago/);
  });

  it("decides nothing from a green whose age cannot be computed, and says the date as it arrived", () => {
    const decision = decideReleaseGate([run("success", "whenever", { id: 14 })], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/the newest green is from whenever/);
  });
});

describe("the gate passes on evidence that is not a failure", () => {
  it("passes when every run in the set is green, and names the newest green", () => {
    const decision = decideReleaseGate([run("success", "2026-12-14T03:00:00Z"), run("success", "2026-12-13T03:00:00Z")], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/2 green runs/);
    expect(decision.warning).toMatch(/the newest green is from 14 December 2026/);
  });

  it("passes when the newest run was cancelled at provisioning with zero steps, and counts it", () => {
    const decision = decideReleaseGate([run("cancelled", "2026-12-14T03:00:00Z", { job_steps: 0, job_runner_assigned: false })], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/1 cancellation before a runner was assigned/);
    expect(decision.warning).toMatch(/no run in that set was green/);
  });

  it("passes when the newest run has not finished, and counts it", () => {
    const decision = decideReleaseGate([run(null, "2026-12-14T19:30:00Z", { status: "in_progress" })], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/1 run still unfinished/);
    expect(decision.message).not.toMatch(/broken/);
  });

  it("passes on the green under an unfinished run, and counts the unfinished one", () => {
    const decision = decideReleaseGate(
      [run(null, "2026-12-14T19:30:00Z", { status: "queued" }), run("success", "2026-12-14T03:00:00Z")],
      { now: NOW },
    );
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/1 run still unfinished/);
    expect(decision.warning).toMatch(/the newest green is from 14 December 2026/);
  });

  it("passes when nothing has ever run, and says macOS is unverified", () => {
    const decision = decideReleaseGate([], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/has ever been recorded/);
    expect(decision.warning).toMatch(/unverified/);
  });

  it("reads only the newest ten runs, so a failure older than that is not consulted", () => {
    const greens = Array.from({ length: MAX_RUNS }, (_, index) => run("success", `2026-12-${String(10 + (index % 7)).padStart(2, "0")}T03:00:00Z`, { id: 100 + index }));
    const decision = decideReleaseGate([...greens, run("failure", "2026-11-01T03:00:00Z", { id: 200 })], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/10 green runs/);
  });

  it("prints a green whose date cannot be read as it arrived, and decides nothing from it", () => {
    const decision = decideReleaseGate([run("success", "whenever", { id: 12 })], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.warning).toMatch(/the newest green is from whenever/);
  });
});

describe("the gate still refuses when it cannot check at all", () => {
  it("rejects when the runs API answers an error", async () => {
    await expect(
      readRecentRuns({ workflow: "macos-portability.yml", repository: "o/r", token: "t", fetchImpl: async () => ({ ok: false, status: 403 }) }),
    ).rejects.toThrow(/403/);
  });

  it("rejects when the jobs API answers an error", async () => {
    await expect(
      readRunSteps({ repository: "o/r", runId: 5, token: "t", fetchImpl: async () => ({ ok: false, status: 500 }) }),
    ).rejects.toThrow(/500/);
  });

  it("returns no step count, rather than zero, when the jobs list comes back empty", async () => {
    const empty = { ok: true, json: async () => ({ total_count: 0, jobs: [] }) };
    await expect(readRunSteps({ repository: "o/r", runId: 5, token: "t", fetchImpl: async () => empty })).resolves.toBeNull();
    const withSteps = { ok: true, json: async () => ({ jobs: [{ steps: [1, 2, 3] }, { steps: [1] }] }) };
    await expect(readRunSteps({ repository: "o/r", runId: 5, token: "t", fetchImpl: async () => withSteps })).resolves.toBe(4);
  });
});

describe("the four states", () => {
  it("classifies a concluded green, a concluded non-green, a provisioning cancellation and an unfinished run", () => {
    expect(classifyRun({ status: "completed", conclusion: "success" })).toBe("green");
    expect(classifyRun({ status: "completed", conclusion: "failure" })).toBe("failed");
    expect(classifyRun({ status: "completed", conclusion: "cancelled", job_steps: 0, job_runner_assigned: false })).toBe("provisioning");
    expect(classifyRun({ status: "queued", conclusion: null })).toBe("unfinished");
    expect(classifyRun({ status: "in_progress", conclusion: null })).toBe("unfinished");
  });

  it("formats a date in plain words, and passes an unreadable one through", () => {
    expect(plainDate({ updated_at: "2026-08-14T03:00:00Z" })).toBe("14 August 2026");
    expect(plainDate({ updated_at: "not a date" })).toBe("not a date");
    expect(plainDate({})).toBe("an unrecorded date");
  });
});

describe("the gate refuses inputs it cannot build a request from", () => {
  const token = "token";
  it("refuses a repository that is not owner/repo", () => {
    expect(() => checkGateInputs({ repository: undefined, workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
    expect(() => checkGateInputs({ repository: "owner", workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
    expect(() => checkGateInputs({ repository: "owner/repo/extra", workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
  });

  it("refuses a workflow that is not a file name", () => {
    expect(() => checkGateInputs({ repository: "owner/repo", workflow: "../secrets.yml", token })).toThrow(/workflow file name/);
  });

  it("refuses a missing token, and accepts the shape the workflow passes", () => {
    expect(() => checkGateInputs({ repository: "owner/repo", workflow: "macos-portability.yml", token: undefined })).toThrow(/GITHUB_TOKEN/);
    expect(() => checkGateInputs({ repository: "MahmoudAbdalrhmanMohamed/resux", workflow: "macos-portability.yml", token })).not.toThrow();
  });
});

// On 28 December 2026 the release stopped because the newest macOS run on main concluded "failure" - and its only job
// had been cancelled after zero steps, with no runner ever assigned. The run-level conclusion cannot tell those apart;
// the job record can. These cases pin the three verdicts the gate has to reach from one payload each: no evidence
// (proceeds, and says macOS was not tested), red (refuses, and names the step), green (proceeds on it).
describe("a run that never got a runner is no evidence about macOS", () => {
  it("proceeds when the newest concluded run recorded zero steps, and says macOS was not tested", () => {
    const decision = decideReleaseGate([run("failure", "2026-12-14T03:00:00Z", { id: 21, job_steps: 0, job_runner_assigned: false })], { now: NOW });
    expect(decision.proceed).toBe(true);
    expect(decision.message).toMatch(/#21/);
    expect(decision.message).toMatch(/macOS was not tested for this release/);
    expect(decision.warning).toMatch(/no runner was ever assigned/);
    expect(decision.message).not.toMatch(/evidence macOS is broken/);
  });

  it("classifies a run-level failure with zero steps as provisioning, and one that ran steps as failed", () => {
    expect(classifyRun({ status: "completed", conclusion: "failure", job_steps: 0, job_runner_assigned: false })).toBe("provisioning");
    // A runner that was assigned and then cancelled before its first step is a run this code touched: zero steps alone
    // does not make it provisioning, and an unread runner field cannot be claimed as "no runner".
    expect(classifyRun({ status: "completed", conclusion: "failure", job_steps: 0, job_runner_assigned: true })).toBe("failed");
    expect(classifyRun({ status: "completed", conclusion: "failure", job_steps: 0 })).toBe("failed");
    expect(classifyRun({ status: "completed", conclusion: "failure", job_steps: 3 })).toBe("failed");
    // A failure whose steps could not be read is still a refusal: an unreadable record is not a runner that never came.
    expect(classifyRun({ status: "completed", conclusion: "failure", job_steps: null })).toBe("failed");
  });

  it("refuses a failure that ran steps, and names the step that failed", () => {
    const decision = decideReleaseGate(
      [run("failure", "2026-12-14T03:00:00Z", { id: 22, job_steps: 6, job_failing_step: "npm run test:portability" })],
      { now: NOW },
    );
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/The step that failed is "npm run test:portability"/);
    expect(decision.message).toMatch(/evidence macOS is broken/);
  });

  it("reads the job record for the three facts it decides on", async () => {
    const payload = {
      ok: true,
      json: async () => ({
        jobs: [
          { runner_name: "", steps: [] },
          { runner_name: "", steps: [{ name: "Checkout", conclusion: "cancelled" }] },
        ],
      }),
    };
    await expect(readRunEvidence({ repository: "o/r", runId: 5, token: "t", fetchImpl: async () => payload }))
      .resolves.toEqual({ steps: 1, runnerAssigned: false, failingStep: null });
    const failed = {
      ok: true,
      json: async () => ({ jobs: [{ runner_name: "macos-15-runner-1", steps: [{ name: "Build", conclusion: "success" }, { name: "Portability", conclusion: "failure" }] }] }),
    };
    await expect(readRunEvidence({ repository: "o/r", runId: 6, token: "t", fetchImpl: async () => failed }))
      .resolves.toEqual({ steps: 2, runnerAssigned: true, failingStep: "Portability" });
    const unreadable = { ok: true, json: async () => ({ total_count: 0, jobs: [] }) };
    await expect(readRunEvidence({ repository: "o/r", runId: 7, token: "t", fetchImpl: async () => unreadable }))
      .resolves.toEqual({ steps: null, runnerAssigned: false, failingStep: null });
  });
});

describe("a runner that was assigned is not a runner that never came", () => {
  it("refuses a run that held a runner and was cancelled before its first step", () => {
    const decision = decideReleaseGate(
      [run("failure", "2026-12-14T03:00:00Z", { id: 41, job_steps: 0, job_runner_assigned: true })],
      { now: NOW },
    );
    expect(decision.proceed).toBe(false);
    expect(decision.message).toMatch(/#41/);
    expect(decision.message).not.toMatch(/no runner was ever assigned/);
  });

  it("still proceeds when the record says no runner was assigned", () => {
    const decision = decideReleaseGate(
      [run("failure", "2026-12-14T03:00:00Z", { id: 42, job_steps: 0, job_runner_assigned: false })],
      { now: NOW },
    );
    expect(decision.proceed).toBe(true);
    expect(decision.message).toMatch(/macOS was not tested for this release/);
  });
});
