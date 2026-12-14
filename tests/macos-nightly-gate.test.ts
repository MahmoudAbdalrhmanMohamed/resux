import { describe, expect, it } from "vitest";
import { assertRecentMacosRun, checkGateInputs } from "../scripts/require-recent-macos-nightly.mjs";

// A gate that is only described as refusing is not a gate. These drive the decision the release workflow makes with a
// payload instead of a live API and a clock: no run at all, a run older than the window, and a run inside it.
const now = Date.parse("2026-12-14T20:00:00Z");
const day = 86400 * 1000;
const runAt = (iso: string) => ({ updated_at: iso });

describe("the release gate on macOS portability", () => {
  it("refuses a release when no successful nightly has ever run on main", () => {
    expect(() => assertRecentMacosRun([], { now })).toThrow(/has ever been recorded/);
    expect(() => assertRecentMacosRun(undefined, { now })).toThrow(/has ever been recorded/);
  });

  it("refuses a release when the newest successful nightly is older than the window", () => {
    const eightDaysAgo = new Date(now - 8 * day).toISOString();
    expect(() => assertRecentMacosRun([runAt(eightDaysAgo)], { now })).toThrow(/more than 7 days/);
  });

  it("refuses a run whose age cannot be read", () => {
    expect(() => assertRecentMacosRun([{ updated_at: "not a date" }], { now })).toThrow(/no readable updated_at/);
  });

  it("allows a release when a successful nightly finished inside the window", () => {
    const sixHoursAgo = new Date(now - 6 * 3600 * 1000).toISOString();
    expect(assertRecentMacosRun([runAt(sixHoursAgo)], { now })).toMatch(/Last successful macos-portability\.yml run on main finished/);
  });

  it("counts the window from the newest run only, so an older green cannot rescue a red", () => {
    const newest = new Date(now - 9 * day).toISOString();
    const older = new Date(now - 1 * day).toISOString();
    // The API asks for the newest successful run; a stale newest means the recent successes are not there.
    expect(() => assertRecentMacosRun([runAt(newest), runAt(older)], { now })).toThrow(/more than 7 days/);
  });
});

// The gate builds a request URL out of two environment-driven values, so both are checked rather than interpolated. A
// repository that is not owner/repo, a workflow that is a path, or no token at all stops the release with a message.
describe("the gate refuses inputs it cannot build a request from", () => {
  const token = "token";
  it("refuses a repository that is not owner/repo", () => {
    expect(() => checkGateInputs({ repository: undefined, workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
    expect(() => checkGateInputs({ repository: "owner", workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
    expect(() => checkGateInputs({ repository: "owner/repo/extra", workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
    expect(() => checkGateInputs({ repository: "owner/repo?x=1", workflow: "macos-portability.yml", token })).toThrow(/owner\/repo/);
  });

  it("refuses a workflow that is not a file name", () => {
    expect(() => checkGateInputs({ repository: "owner/repo", workflow: "../secrets.yml", token })).toThrow(/workflow file name/);
    expect(() => checkGateInputs({ repository: "owner/repo", workflow: "", token })).toThrow(/workflow file name/);
  });

  it("refuses a missing token, and accepts the shape the workflow passes", () => {
    expect(() => checkGateInputs({ repository: "owner/repo", workflow: "macos-portability.yml", token: undefined })).toThrow(/GITHUB_TOKEN/);
    expect(() => checkGateInputs({ repository: "owner/repo", workflow: "macos-portability.yml", token })).not.toThrow();
    expect(() => checkGateInputs({ repository: "MahmoudAbdalrhmanMohamed/resux", workflow: "macos-portability.yml", token })).not.toThrow();
  });
});
