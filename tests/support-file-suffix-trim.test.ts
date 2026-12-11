import { describe, expect, it } from "vitest";
import { trimSupportFileSuffixes } from "../dist/core/text.js";

/**
 * `supportFileBaseName` in the compiler used to strip the mode suffixes with
 * `base.replace(/(?:\.global|\.client|\.server)+$/, "")`. The pattern is not anchored at the start, so at every
 * position the engine consumes the whole remaining run and then fails the end anchor, which is quadratic in the length
 * of the run. A basename is capped by the filesystem at 255 bytes, so no project can feel this; the change is class
 * consistency with the other trims in `src/core/text.ts`, and it must not be reported as a speed win.
 *
 * This test calls the helper directly, so it holds the scan rather than the build: the old pattern is not reachable
 * from a filename long enough to time, which is exactly why it needs a seam.
 */

const rows: Array<[string, string]> = [
  ["auth.global", "auth"],
  ["auth.client", "auth"],
  ["auth.server", "auth"],
  ["auth", "auth"],
  ["auth.global.client", "auth"],
  ["auth.client.server.global", "auth"],
  [".global", ""],
  [".global.client", ""],
  ["auth.globalx", "auth.globalx"],
  ["auth.GLOBAL", "auth.GLOBAL"],
  ["global", "global"],
  ["auth.global.", "auth.global."],
  ["my.global.component.global", "my.global.component"],
  ["", ""],
];

describe("trimSupportFileSuffixes", () => {
  it("returns exactly what the pattern returned for each case", () => {
    for (const [value, trimmed] of rows) {
      expect(trimSupportFileSuffixes(value), JSON.stringify(value)).toBe(trimmed);
      // The pattern itself, as the statement of what "exactly" means, on the short inputs where it is safe to run.
      expect(trimSupportFileSuffixes(value)).toBe(value.replace(/(?:\.global|\.client|\.server)+$/, ""));
    }
  });

  it("scans in one pass, so a long run does not cost quadratically", () => {
    const timed = (repetitions: number): number => {
      // The trailing "x" is what makes the old pattern quadratic: with the run reaching the end of the string the first
      // position matches and the anchor succeeds, so only a run followed by another character costs at every position.
      const value = `auth${".global".repeat(repetitions)}x`;
      const started = performance.now();
      for (let index = 0; index < 200; index += 1) {
        trimSupportFileSuffixes(value);
      }
      return performance.now() - started;
    };

    timed(500); // warm-up
    const small = Math.max(timed(500), 0.05);
    const big = timed(4000);

    // Linear work would put the ratio near 8. The pattern sat at roughly the square of the size step, so 20 sits in the
    // gap rather than a hair from the linear ratio, the same shape the other trims in this file are judged by.
    expect(big / small).toBeLessThan(20);
  });

  it("strips a run far longer than any filename without stalling", () => {
    const value = `auth${".server".repeat(20_000)}`;
    const started = performance.now();
    expect(trimSupportFileSuffixes(value)).toBe("auth");
    expect(performance.now() - started).toBeLessThan(50);
  });
});
