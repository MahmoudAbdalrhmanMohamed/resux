import { appendFileSync, readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";

/**
 * The video component's style trim used to be `props.style.trim().replace(/;+\s*$/, "")`, a pattern matching a run of
 * semicolons followed by optional whitespace at the end of the string. It is not anchored at the start, so at every
 * position the engine consumes the whole remaining run and then fails the end anchor: quadratic in the length of the
 * run. Measured on the pattern itself, one call with a run of semicolons followed by a failing character costs
 * 1.07 ms at 1 000 semicolons, 4.26 ms at 2 000, 18.67 ms at 4 000 and 69.62 ms at 8 000.
 *
 * It appeared twice: `src/runtime/index.ts` for the server render and `src/runtime/client-source/part-08.ts` for the
 * client copy that ships as text. Both now call a backward scan. The callers trim the value first, so there is no
 * trailing whitespace left for the old pattern's whitespace tail to match, which is why the scan only strips
 * semicolons.
 *
 * The oracle is frozen, not live. `tests/fixtures/style-semicolon-cases.json` holds 26 rows generated from
 * origin/main at 743b319, because SonarCloud scans test files here and a copy of the pattern would put a fresh
 * S8786 on new code.
 */

const clientSource = getClientRuntimeSource();

type Row = { value: string; trimmed: string };
const table = JSON.parse(
  readFileSync(
    new URL("./fixtures/style-semicolon-cases.json", import.meta.url),
    "utf8",
  ),
) as { source: string; rows: Row[] };

/** The scan as it ships in the client runtime, lifted out of the chunk's own text rather than re-implemented here. */
function shippedClientScan(): (value: string) => string {
  const start = clientSource.indexOf("function trimClientTrailingSemicolons(");
  expect(
    start,
    "the client runtime no longer defines trimClientTrailingSemicolons",
  ).toBeGreaterThan(-1);
  const end = clientSource.indexOf("\n}\n", start);
  expect(end, "the client runtime's scan has no end").toBeGreaterThan(start);
  const window = new Window({ url: "http://localhost/" });
  window.eval(clientSource.slice(start, end + 3));
  return window.eval("trimClientTrailingSemicolons") as (
    value: string,
  ) => string;
}

const BATCH = 200;

/** Times a batch of calls, stopping early once the bound is blown so a regression reports a number in seconds. */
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
 * Five batches, median. A minimum keeps the fastest sample, and the fastest sample is the one most likely to have been
 * measured during a scheduling gap rather than doing the work: the sibling media suite, same shape, failed the Windows
 * runner at 20.58x against a bound of 20 with a minimum of three.
 */
const medianOfFive = (run: () => void, limitMs: number): number =>
  Array.from({ length: 5 }, () => batchOf(run, limitMs)).sort((left, right) => left - right)[2];

/** Bounded warm-up: an unbounded one is where a slow implementation sits silently and no timeout can interrupt it. */
const warmUp = (run: () => void, budgetMs: number): void => {
  const started = performance.now();
  for (let index = 0; index < 20; index += 1) {
    run();
    if (performance.now() - started > budgetMs) {
      return;
    }
  }
};

/** Prints a timing line and, in CI, appends it to the job summary so a green run's numbers are readable. */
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

describe("the style semicolon trim is a scan, not a backtracking pattern", () => {
  it(`returns what the pattern returned for all ${table.rows.length} frozen cases`, () => {
    const scan = shippedClientScan();
    for (const row of table.rows) {
      // The call site trims first, then strips the run, which is what the old pattern did after trim.
      expect(
        scan(row.value.trim()),
        JSON.stringify(row.value.slice(0, 30)),
      ).toBe(row.trimmed);
    }
  });

  it("leaves no call site on the old shape, in the client runtime or the server runtime", () => {
    const serverSource = readFileSync(
      new URL("../src/runtime/index.ts", import.meta.url),
      "utf8",
    );
    expect(
      clientSource.includes(";+\\s*$"),
      "the client runtime still carries the backtracking semicolon pattern",
    ).toBe(false);
    expect(
      serverSource.includes(";+\\s*$"),
      "src/runtime/index.ts still carries the backtracking semicolon pattern",
    ).toBe(false);
    expect(
      clientSource.includes("function trimClientTrailingSemicolons("),
      "the client runtime lost its scan",
    ).toBe(true);
    expect(
      serverSource.includes("function trimRuntimeTrailingSemicolons("),
      "the server runtime lost its scan",
    ).toBe(true);
  });

  it("stays flat on a long run of semicolons", () => {
    const scan = shippedClientScan();
    // Two shapes, because they catch two different regressions, the same split the trailing-slash suite uses.
    // "run then x": the run cannot reach the end anchor, so a scan returns on its first character and this shape
    // measures almost nothing when the code is right. It is where the old pattern explodes: 69.62 ms a call at 8 000
    // semicolons, growing fourfold per doubling. Only the runaway bound belongs on this shape.
    const runaway = "color: red" + ";".repeat(16_000) + "x";
    // "run at the end": the scan walks the whole run, so this is the shape that carries real work and the growth ratio.
    const small = "color: red" + ";".repeat(16_000);
    const big = "color: red" + ";".repeat(128_000);
    expect(scan(runaway)).toBe(runaway);
    expect(scan(small)).toBe("color: red");
    warmUp(() => scan(runaway), 500);
    warmUp(() => scan(small), 500);
    const runawayMs = batchOf(() => scan(runaway), 2_000);
    const smallMs = medianOfFive(() => scan(small), 2_000);
    expect(
      runawayMs,
      `run-then-x shape: ${runawayMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    expect(
      smallMs,
      `run-at-end 16 000 semicolons: ${smallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    // The 128 000 leg only once the small one has proved the implementation is affordable.
    expect(scan(big)).toBe("color: red");
    warmUp(() => scan(big), 500);
    const bigMs = medianOfFive(() => scan(big), 9_000);
    expect(
      bigMs,
      `run-at-end 128 000 semicolons: ${bigMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(9_000);
    // Eight times the input: about 8x for a scan, about 64x for the pattern this replaced. 30 sits in that gap; a
    // bound of 20 did not, and failed the Windows runner at 20.58x on the sibling media suite. The ratio is a
    // noise-excursion detector, not a quadratic detector, and the absolute bounds above fire first.
    const growth = bigMs / Math.max(smallMs, 0.05);
    reportTiming(
      "style semicolon scan growth (client)",
      `style semicolon scan growth (client): 16k=${smallMs.toFixed(3)}ms 128k=${bigMs.toFixed(3)}ms ratio=${growth.toFixed(2)}x`,
    );
    expect(
      growth,
      `run-at-end 16k=${smallMs.toFixed(3)}ms 128k=${bigMs.toFixed(3)}ms`,
    ).toBeLessThan(30);
  }, 60_000);
});
