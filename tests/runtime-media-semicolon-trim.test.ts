import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeMediaSource } from "resuxjs/runtime";

/**
 * The style trim in the lazy media chunk used to be a pattern matching a run of semicolons anchored at the end of
 * the string. It is not anchored at the start, so at every position the engine consumes the whole remaining run and
 * then fails the end anchor: quadratic in the length of the run, on a style attribute the browser hands over.
 *
 * This chunk ships separately from the main runtime, so the guard that reads getClientRuntimeSource() could not see
 * it. Both facts are covered here: the scan returns what the pattern returned, and the chunk carries no copy of it.
 *
 * The oracle is frozen, not live. `tests/fixtures/media-semicolon-cases.json` holds 26 named rows generated from
 * origin/main at 35e2a91, and the 500 000-string differential below is a digest computed the same way, because
 * SonarCloud scans test files here and a copy of the pattern would put a fresh S8786 on new code.
 */

const mediaSource = getClientRuntimeMediaSource();

type Row = { value: string; trimmed: string };
const table = JSON.parse(
  readFileSync(
    new URL("./fixtures/media-semicolon-cases.json", import.meta.url),
    "utf8",
  ),
) as { source: string; rows: Row[] };

/** The function as it ships, lifted out of the chunk's own text rather than re-implemented here. */
function shippedTrim(): (value: string) => string {
  const start = mediaSource.indexOf("function trimMediaTrailingSemicolons(");
  expect(
    start,
    "the media chunk no longer defines trimMediaTrailingSemicolons",
  ).toBeGreaterThan(-1);
  const end = mediaSource.indexOf("\n}\n", start);
  expect(end, "the media chunk's scan has no end").toBeGreaterThan(start);
  const window = new Window({ url: "http://localhost/" });
  window.eval(mediaSource.slice(start, end + 3));
  return window.eval("trimMediaTrailingSemicolons") as (
    value: string,
  ) => string;
}

function* fuzzInputs(): Generator<string> {
  let state = 0x2f6e2b1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
  const alphabet = [";", " ", "\n", "a", "0", ":", "-", "x"];
  for (let index = 0; index < 500_000; index += 1) {
    const length = next() % 24;
    let value = "";
    for (let character = 0; character < length; character += 1) {
      value += alphabet[next() % alphabet.length];
    }
    yield value;
  }
}

// Digest of `index:input=>output` over the 500 000 strings below, computed on origin/main at 35e2a91 with the pattern
// that shipped, and recomputed with the backward scan to confirm the two agree before this constant was written.
const FROZEN_FUZZ_DIGEST =
  "1043c91c84d66524d30eaa490434cbe9fbe254f99d3380a9959dab7a1c29e8ec";

describe("the media chunk's style trim is a scan, not a backtracking pattern", () => {
  it(`returns what the pattern returned for all ${table.rows.length} frozen cases`, () => {
    const trim = shippedTrim();
    expect(table.rows.length).toBeGreaterThan(20);
    for (const row of table.rows) {
      expect(trim(row.value), JSON.stringify(row.value.slice(0, 30))).toBe(
        row.trimmed,
      );
    }
  });

  it("returns byte-identical output on 500 000 differential strings", () => {
    const trim = shippedTrim();
    const hash = createHash("sha256");
    let index = 0;
    for (const value of fuzzInputs()) {
      hash.update(
        `${index}:${JSON.stringify(value)}=>${JSON.stringify(trim(value))}\n`,
      );
      index += 1;
    }
    expect(index).toBe(500_000);
    expect(hash.digest("hex")).toBe(FROZEN_FUZZ_DIGEST);
  }, 120_000);

  it("ships no copy of the pattern it replaced", () => {
    expect(mediaSource).toContain("trimMediaTrailingSemicolons(");
    expect(mediaSource).not.toContain("/;+$/");
  });

  it("grows linearly on a run at the end, which is the shape that does the work", () => {
    const trim = shippedTrim();
    const BATCH = 200;
    const REPEATS = 3;
    // A run at the end of the string, so the scan walks it. The x shape would measure a scan returning on its first
    // character, which is a floor rather than a measurement, and it is the guard's job to catch the pattern there.
    const small = "a" + ";".repeat(16_000);
    const big = "a" + ";".repeat(64_000);
    expect(trim(small)).toBe("a");
    expect(trim(big)).toBe("a");
    // Warm both sizes first: a timing assertion in a cold process measures the JIT, not the algorithm.
    for (let index = 0; index < 20; index += 1) {
      trim(small);
      trim(big);
    }
    // Minimum of repeats, never a mean: the scheduler can add time but never subtract it.
    const best = (value: string): number => {
      let lowest = Number.POSITIVE_INFINITY;
      for (let repeat = 0; repeat < REPEATS; repeat += 1) {
        const started = performance.now();
        for (let index = 0; index < BATCH; index += 1) {
          trim(value);
        }
        lowest = Math.min(lowest, performance.now() - started);
      }
      return lowest;
    };
    const smallMs = best(small);
    const bigMs = best(big);
    // The small batch has to be doing real work for a ratio to mean anything: a no-op over 200 calls reads as
    // microseconds. This is a floor on the shape, not a performance bound, so a slow runner cannot fail it.
    expect(
      smallMs,
      `16 000 semicolons: ${smallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeGreaterThan(1);
    // Four times the input is about four times the cost when the scan is linear, sixteen when it backtracks.
    expect(
      bigMs / smallMs,
      `16k=${smallMs.toFixed(3)}ms 64k=${bigMs.toFixed(3)}ms`,
    ).toBeLessThan(8);
  }, 60_000);
});
