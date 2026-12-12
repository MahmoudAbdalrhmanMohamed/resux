import { describe, expect, it } from "vitest";
import { groupByTransition, progressAnnouncementFailure } from "../scripts/indicator-progress.mjs";

// The browser check this feeds was red about one run in four on correct behaviour: it compared aria-valuenow across a
// 400 ms sleep, and a bar that reaches 100 as one transition completes and starts the next at 22 is not going backwards.
// These pin both halves of the replacement - the sequence that produced the false red has to pass, and a bar that
// announces nothing, or steps back inside one transition, still has to fail.

type Sample = { transition: number; value: number; text: string; pending: boolean };

function samples(entries: Array<[number, number, string, boolean?]>): Sample[] {
  return entries.map(([transition, value, text, pending = true]) => ({ transition, value, text, pending }));
}

describe("the indicator's announcement", () => {
  it("passes on the completion-then-restart sequence that made the old check red", () => {
    const recorded = samples([
      [1, 22, "Loading", true],
      [1, 48, "Loading", true],
      [1, 100, "Loading", true],
      [1, 100, "Loaded", false],
      [2, 22, "Loading", true],
      [2, 61, "Loading", true],
    ]);
    expect(progressAnnouncementFailure(recorded)).toBeNull();
  });

  it("passes when a single transition announces its progress and then completes", () => {
    const recorded = samples([
      [1, 0, "Idle", true],
      [1, 22, "Loading", true],
      [1, 55, "Loading", true],
      [1, 100, "Loaded", false],
    ]);
    expect(progressAnnouncementFailure(recorded)).toBeNull();
  });

  it("fails on a bar that never announces its progress", () => {
    // What the mutation does: the bar moves, but aria-valuenow and aria-valuetext are never set, so every sample reads
    // the same nothing.
    const recorded = samples([
      [1, 0, "", true],
      [1, 0, "", true],
      [1, 0, "", true],
    ]);
    expect(progressAnnouncementFailure(recorded)).toMatch(/never changed while transition 1 was pending/);
  });

  it("passes when the bar resets to idle as the transition completes", () => {
    // Recorded from a real run: the bar ramps to 52 and then reports 0 as it returns to idle, still inside the
    // transition. That is the announcement ending, not a backwards step.
    const recorded = samples([
      [1, 22, "Loading", true],
      [1, 52, "Loading", true],
      [1, 0, "Idle", false],
    ]);
    expect(progressAnnouncementFailure(recorded)).toBeNull();
  });

  it("fails when the announcement restarts inside one transition", () => {
    const recorded = samples([
      [1, 40, "Loading", true],
      [1, 0, "Idle", true],
      [1, 30, "Loading", true],
    ]);
    expect(progressAnnouncementFailure(recorded)).toMatch(/restarted inside transition 1/);
  });

  it("fails when the value steps back inside one transition", () => {
    const recorded = samples([
      [1, 60, "Loading", true],
      [1, 20, "Loading", true],
    ]);
    expect(progressAnnouncementFailure(recorded)).toMatch(/went backwards inside transition 1: 60 then 20/);
  });

  it("fails when no transition reported anything at all", () => {
    expect(progressAnnouncementFailure([])).toMatch(/never reported progress during a route transition/);
  });

  it("counts a change of text alone as an announcement", () => {
    const recorded = samples([
      [1, 100, "Loading", true],
      [1, 100, "Finishing", true],
    ]);
    expect(progressAnnouncementFailure(recorded)).toBeNull();
  });

  it("ignores samples taken outside any transition", () => {
    const groups = groupByTransition(samples([[0, 0, "Idle", false], [1, 22, "Loading", true]]));
    expect(groups.map(([transition]) => transition)).toEqual([1]);
  });
});
