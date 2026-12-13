import { appendFileSync, readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";
import {
  trimLeadingSlashes,
  trimSurroundingSlashes,
  trimTrailingDots,
  trimTrailingSeparators,
  trimTrailingSlashes,
} from "../dist/core/text.js";

/**
 * The trailing-slash trim used to be `value.replace(/\/+$/, "")`, which is quadratic: the pattern is not anchored at the
 * start, so at every position the engine consumes the whole remaining run of slashes and then fails the end anchor. The
 * client router runs it on `location.pathname`, which the browser hands over raw, so a path with thousands of trailing
 * slashes costs milliseconds per call with no app cooperation at all. The server normalizes first on its own routes, so
 * the reachable half is the browser.
 *
 * `tests/fixtures/trailing-slash-cases.json` is a frozen table generated from origin/main at 19aab7f: the server column
 * is what the old pattern returned for each value, and the client column is what the client runtime's own pathname
 * normalizer returned for it. The first 35 rows came from that head in one pass; the other 10 were added afterwards, from
 * the same head's code, to cover a run followed by a space, a tab, a newline, a query and a hash, a run in the middle and
 * a run followed by a character. Each row is `{ value, trimmed }`, and the two columns are two different functions, not two
 * copies of one: the client normalizer splits on `?` and `#` before it trims, so `/a//?` trims to `/a` there and is left
 * alone by the server pattern. It is data, not a second copy of the pattern, for the reason the sizes suite records:
 * SonarCloud scans tests here and a copy of the pattern would put a fresh S8786 on new code.
 */

type Row = { value: string; trimmed: string };

const BATCH = 200;
/**
 * Times a batch of calls, but stops early once the caller's own bound has been blown, so a regression reports a number in
 * seconds instead of running to completion. A cut-short batch is over the bound by construction, which is what the
 * caller asserts on.
 */
const batchOf = (run: () => void, limitMs: number): number => {
  const started = performance.now();
  for (let index = 0; index < BATCH; index += 1) {
    run();
    if (performance.now() - started > limitMs) {
      break;
    }
  }
  return performance.now() - started;
};

/**
 * Three batches, minimum. One sample is a ratio of two single measurements, and on a contended runner either leg can
 * land several times off: the same 4x step that measured 2.95x and 3.98x on an idle machine measured 10.62x with four
 * CPU hogs running, because the small leg happened to land at 6.6 ms. A minimum keeps a scheduling gap on one leg out
 * of the ratio.
 */
const bestOfThree = (run: () => void, limitMs: number): number =>
  Math.min(batchOf(run, limitMs), batchOf(run, limitMs), batchOf(run, limitMs));

/**
 * Prints a timing line and, in CI, appends it to the job summary. A passing job's log is not readable without admin
 * rights, so the ratio that a later flake needs to be compared against would otherwise be invisible: the summary is
 * readable from the API on any run, green or red.
 */
const reportTiming = (title: string, line: string): void => {
  console.log(line);
  // A workflow command becomes an annotation on the check run, which is readable through the API; the job summary file
  // is not attached to the check run on this runner, and the job log needs admin rights to read.
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::notice title=${title}::${line}`);
  }
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }
  appendFileSync(summaryPath, `${line}\n`);
};

/**
 * Warm-up with an early stop, for the same reason batchOf has one. An unbounded warm-up is the one place in this file
 * where a slow implementation can sit silently: a per-character copy quadratic returns the right answer for a single
 * 16 000-character call after about 2 s, so nothing fails there, and twenty unbounded warm-up iterations of a
 * 128 000-character call is half an hour of synchronous work that vitest's timeout cannot interrupt.
 */
const warmUp = (run: () => void, budgetMs: number): void => {
  const started = performance.now();
  for (let index = 0; index < 20; index += 1) {
    run();
    if (performance.now() - started > budgetMs) {
      return;
    }
  }
};

const tables = JSON.parse(
  readFileSync(
    new URL("./fixtures/trailing-slash-cases.json", import.meta.url),
    "utf8",
  ),
) as { server: Row[]; client: Row[]; surrounding: Row[] };

async function runInClientRuntime<T>(body: string): Promise<T> {
  const window = new Window({ url: "http://localhost/" });
  try {
    const source = getClientRuntimeSource()
      .replaceAll("import.meta", "({env:{DEV:false}})")
      .replace(/^export \{[^}]*\};?\s*$/gm, "")
      .replace(/^export (?=(async )?(function|const|let|var|class))/gm, "");
    window.eval(source);
    return window.eval(`(() => { ${body} })()`) as T;
  } finally {
    await window.happyDOM.close();
  }
}

describe("the trailing-slash trim is a scan, not a backtracking pattern", () => {
  it(`returns what the pattern returned for all ${tables.server.length} frozen server cases`, () => {
    for (const row of tables.server) {
      expect(
        trimTrailingSlashes(row.value),
        JSON.stringify(row.value.slice(0, 30)),
      ).toBe(row.trimmed);
    }
  });

  it("trims build separators and host dots the same way", () => {
    expect(trimTrailingSeparators("C:\\app\\\\")).toBe("C:\\app");
    expect(trimTrailingSeparators("/app///")).toBe("/app");
    expect(trimTrailingSeparators("/")).toBe("");
    expect(trimTrailingDots("example.com...")).toBe("example.com");
    expect(trimTrailingDots("...")).toBe("");
    expect(trimTrailingDots("example.com")).toBe("example.com");
  });

  it("stays flat on a long run of slashes", () => {
    // Two shapes, because they catch two different regressions.
    //
    // "ends in x": the run cannot reach the end anchor, so a scan returns on its first character and this shape measures
    // almost nothing when the code is right. It is where a backtracking pattern explodes instead: main's costs 82.7 ms a
    // call at 16 000 slashes and 1 319 ms at 64 000. Only the runaway bound belongs on this shape.
    const runaway = "/a" + "/".repeat(16_000) + "x";
    // "run at the end": the scan walks the whole run, so this is the shape that carries real work and the growth ratio.
    // The old pattern succeeds here on its first attempt, so it is not the shape that catches the old code.
    const small = "/a" + "/".repeat(16_000);
    const big = "/a" + "/".repeat(128_000);
    // The order below is the point. Everything that can be measured cheaply happens first, and the 128 000-character
    // leg is only touched once the 16 000-character leg has proved the implementation is affordable.
    //
    // What catches what, in the order it fires:
    //   1. The correctness assertions on the 16 000-character shapes. A per-character copy quadratic still returns the
    //      right answer here, in about 2 s a call, so this does not catch it; it catches a wrong answer.
    //   2. The runaway bound and the small leg's absolute bound, both of which stop early. A per-character copy
    //      quadratic blows the 2 000 ms small bound on its first batch, so it reports a number in a few seconds.
    //   3. Only then the 128 000-character leg: its correctness, its absolute bound, and the growth ratio.
    //   4. The growth ratio is last and is not a quadratic detector. A real quadratic never reaches it. Its job is the
    //      other failure mode: one noisy sample on a slow or contended runner, which is what crossed on windows-latest
    //      at 8.0126x on the old 4x step with a bound of 8. The same 4x step measured 2.95x to 3.98x idle and 10.62x
    //      under four CPU hogs. Eight times the input is about eight times the cost for a scan and about sixty-four for
    //      a backtracking pattern, so 20 sits in that gap rather than 0.16% from the edge of the linear ratio.
    expect(trimTrailingSlashes(runaway)).toBe(runaway);
    expect(trimTrailingSlashes(small)).toBe("/a");
    // Bounded warm-up: a timing assertion in a cold process measures the JIT, not the algorithm, but an unbounded warm-up
    // is where a slow implementation sits silently for half an hour. See warmUp.
    warmUp(() => trimTrailingSlashes(runaway), 500);
    warmUp(() => trimTrailingSlashes(small), 500);
    const runawayMs = batchOf(() => trimTrailingSlashes(runaway), 2_000);
    const smallMs = bestOfThree(() => trimTrailingSlashes(small), 2_000);
    // A runaway bound so a backtracking pattern reports itself in seconds rather than minutes.
    expect(
      runawayMs,
      `runaway shape: ${runawayMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    expect(
      smallMs,
      `run-at-end 16 000 slashes: ${smallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    expect(trimTrailingSlashes(big)).toBe("/a");
    warmUp(() => trimTrailingSlashes(big), 500);
    const bigMs = bestOfThree(() => trimTrailingSlashes(big), 9_000);
    expect(
      bigMs,
      `run-at-end 128 000 slashes: ${bigMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(9_000);
    const growth = bigMs / Math.max(smallMs, 0.05);
    // Printed and summarised on every run, so a red run carries the two times and the ratio instead of only the
    // assertion, and a green run's numbers are readable from the job summary.
    reportTiming(
      "trailing-slash growth (server)",
      `trailing-slash growth (server): 16k=${smallMs.toFixed(3)}ms 128k=${bigMs.toFixed(3)}ms ratio=${growth.toFixed(2)}x`,
    );
    expect(
      growth,
      `run-at-end 16k=${smallMs.toFixed(3)}ms 128k=${bigMs.toFixed(3)}ms`,
    ).toBeLessThan(20);
  }, 60_000);

  it(`returns what the client pattern returned for all ${tables.client.length} frozen client cases`, async () => {
    const payload = JSON.stringify(tables.client.map((row) => row.value));
    const actual = await runInClientRuntime<string[]>(`
      const paths = ${payload};
      return paths.map((value) => activeLinkPathname(value));
    `);
    for (const [index, row] of tables.client.entries()) {
      expect(actual[index], JSON.stringify(row.value.slice(0, 30))).toBe(
        row.trimmed,
      );
    }
  });

  it("stays flat on a long run of slashes in the client runtime", async () => {
    const [entry] = await runInClientRuntime<
      {
        runawayMs: number;
        smallMs: number;
        bigMs: number;
        ratios: number[];
        runaway: string;
        small: string;
        big: string | null;
      }[]
    >(`
      const BATCH = 200;
      // See the server test for why the two shapes are split: the x shape explodes a backtracking pattern and measures
      // nothing for a scan, the run-at-end shape carries the work and the growth ratio.
      const runaway = "/a" + "/".repeat(16000) + "x";
      const small = "/a" + "/".repeat(16000);
      const big = "/a" + "/".repeat(128000);
      const runawayTrimmed = activeLinkPathname(runaway);
      const smallTrimmed = activeLinkPathname(small);
      // Bounded warm-up and cheap legs first, for the reason the server test records: an unbounded warm-up on a slow
      // implementation sits there for half an hour and no timeout can interrupt synchronous work.
      const warmUp = (value, budgetMs) => {
        const started = performance.now();
        for (let index = 0; index < 20; index += 1) {
          activeLinkPathname(value);
          if (performance.now() - started > budgetMs) return;
        }
      };
      warmUp(runaway, 500);
      warmUp(small, 500);
      const time = (value, limitMs) => {
        const started = performance.now();
        for (let index = 0; index < BATCH; index += 1) {
          activeLinkPathname(value);
          if (performance.now() - started > limitMs) break;
        }
        return performance.now() - started;
      };
      // Three batches, minimum: see bestOfThree in the server test.
      const bestOfThree = (value, limitMs) =>
        Math.min(time(value, limitMs), time(value, limitMs), time(value, limitMs));
      const result = {
        runawayMs: time(runaway, 2000),
        smallMs: bestOfThree(small, 2000),
        bigMs: 0,
        ratios: [],
        runaway: runawayTrimmed,
        small: smallTrimmed,
        big: null,
      };
      // The 128 000-character leg only once the small one has proved the implementation is affordable.
      if (result.smallMs <= 2000) {
        result.big = activeLinkPathname(big);
        warmUp(big, 500);
        result.bigMs = bestOfThree(big, 9000);
        // Three ratios rather than one, so the assertion can take the median: see the note there.
        for (let sample = 0; sample < 3; sample += 1) {
          const smallLeg = Math.max(time(small, 2000), 0.05);
          const bigLeg = time(big, 9000);
          result.ratios.push(bigLeg / smallLeg);
        }
      }
      return [result];
    `);
    expect(entry.runaway).toBe("/a" + "/".repeat(16_000) + "x");
    expect(entry.small).toBe("/a");
    expect(
      entry.runawayMs,
      `runaway shape: ${entry.runawayMs.toFixed(3)} ms for 200 calls`,
    ).toBeLessThan(2_000);
    expect(
      entry.smallMs,
      `run-at-end 16 000 slashes: ${entry.smallMs.toFixed(3)} ms for 200 calls`,
    ).toBeLessThan(2_000);
    // Reached only when the small leg was affordable; a runaway implementation fails above, with a number.
    expect(entry.big).toBe("/a");
    expect(
      entry.bigMs,
      `run-at-end 128 000 slashes: ${entry.bigMs.toFixed(3)} ms for 200 calls`,
    ).toBeLessThan(9_000);
    // Eight times the input: about 8x for a scan, about 64x for a backtracking pattern, bound at 20. The ratio is a
    // noise-excursion detector, not a quadratic detector; the absolute bounds and the correctness assertions above
    // catch a real quadratic first. See the server test for the measurements behind that.
    // The median of three ratios, for the reason the sibling timing test on main records: each leg is a few
    // milliseconds, close enough to a shared runner's scheduling noise that one pair read 22.52 against this ceiling on
    // a windows-latest job while the same code measures 1.0-2.0 here. A median still cannot hide a quadratic scan, which
    // lands near 64, so this is a longer proof, not a looser one. Do not tighten it back to a single sample.
    const growth = [...entry.ratios].sort((left, right) => left - right)[Math.floor(entry.ratios.length / 2)];
    reportTiming(
      "trailing-slash growth (client)",
      `trailing-slash growth (client): 16k=${entry.smallMs.toFixed(3)}ms 128k=${entry.bigMs.toFixed(3)}ms `
      + `ratios=${entry.ratios.map((ratio) => ratio.toFixed(2)).join(", ")} median=${growth.toFixed(2)}x`,
    );
    expect(
      growth,
      `run-at-end 16k=${entry.smallMs.toFixed(3)}ms 128k=${entry.bigMs.toFixed(3)}ms `
      + `ratios=${entry.ratios.map((ratio) => ratio.toFixed(2)).join(", ")}`,
    ).toBeLessThan(20);
  }, 60_000);

  it("ships the shared scan in the client source and uses it in all three places", async () => {
    const source = getClientRuntimeSource();
    expect(source).toContain("function trimClientTrailingSlashes(");
    const uses = source.split("trimClientTrailingSlashes(").length - 1;
    // The definition plus the i18n path, the active-link path and the route payload key.
    expect(uses).toBeGreaterThanOrEqual(4);
  });

  it(`returns what /^\\/+|\\/+$/g returned for all ${tables.surrounding.length} frozen surrounding cases`, () => {
    expect(tables.surrounding.length).toBeGreaterThan(10);
    for (const row of tables.surrounding) {
      expect(
        trimSurroundingSlashes(row.value),
        `value=${JSON.stringify(row.value.slice(0, 40))}`,
      ).toBe(row.trimmed);
    }
  });

  it("trims the leading run with a forward scan, so a long run at the front is linear too", () => {
    const small = "/".repeat(16_000) + "a";
    const big = "/".repeat(128_000) + "a";
    expect(trimLeadingSlashes(small)).toBe("a");
    // Bounded warm-up, same reason as the other timing assertions in this file.
    warmUp(() => trimLeadingSlashes(small), 500);
    const smallMs = bestOfThree(() => trimLeadingSlashes(small), 2_000);
    expect(
      smallMs,
      `16 000 leading slashes: ${smallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    // The 128 000 leg only once the small one has proved the implementation is affordable.
    expect(trimLeadingSlashes(big)).toBe("a");
    warmUp(() => trimLeadingSlashes(big), 500);
    const bigMs = bestOfThree(() => trimLeadingSlashes(big), 9_000);
    expect(
      bigMs,
      `128 000 leading slashes: ${bigMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(9_000);
    // Eight times the input: about 8x for a scan, about 64x for a backtracking pattern, so 20 sits in that gap. This
    // assertion carried a 4x step with a bound of 8, the shape that crossed at 8.0126x on windows-latest.
    const growth = bigMs / Math.max(smallMs, 0.05);
    reportTiming(
      "leading-slash scan growth",
      `leading-slash scan growth: 16k=${smallMs.toFixed(3)}ms 128k=${bigMs.toFixed(3)}ms ratio=${growth.toFixed(2)}x`,
    );
    expect(
      growth,
      `leading-run 16k=${smallMs.toFixed(3)}ms 128k=${bigMs.toFixed(3)}ms`,
    ).toBeLessThan(20);
  });

  it("leaves no call site on the old shape: the breadcrumb builder trims through the helper", () => {
    const source = readFileSync(
      new URL("../src/aeo/jsonld.ts", import.meta.url),
      "utf8",
    );
    expect(source).toContain("trimSurroundingSlashes(");
    expect(source).not.toContain("/^\\/+|\\/+$/g");
  });
});
