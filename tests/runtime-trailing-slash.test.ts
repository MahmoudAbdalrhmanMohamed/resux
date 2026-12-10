import { readFileSync } from "node:fs";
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
const batchOf = (run: () => void): number => {
  const started = performance.now();
  for (let index = 0; index < BATCH; index += 1) {
    run();
  }
  return performance.now() - started;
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
    const small = "/a" + "/".repeat(16_000) + "x";
    const big = "/a" + "/".repeat(64_000) + "x";
    // The run is followed by a non-slash on purpose. A run at the very end of the string makes the old pattern succeed
    // on its first attempt and cost nothing; the quadratic case is a run that cannot be followed by the end anchor.
    expect(trimTrailingSlashes(small)).toBe(small);
    expect(trimTrailingSlashes(big)).toBe(big);
    // Warm both sizes before timing anything. A timing assertion in a cold process measures the JIT, not the algorithm:
    // the scan costs 5 to 7 ms across the first few calls in a fresh process and 0.3 to 1.1 ms once warm.
    for (let index = 0; index < 20; index += 1) {
      trimTrailingSlashes(small);
      trimTrailingSlashes(big);
    }
    const smallMs = batchOf(() => trimTrailingSlashes(small));
    const bigMs = batchOf(() => trimTrailingSlashes(big));
    // A runaway bound so a regression fails in seconds rather than minutes; 2 000 ms is thousands of times the cost.
    expect(
      smallMs,
      `16 000 slashes: ${smallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    // Growth, not an absolute: four times the input costs about four times as much when the scan is linear and about
    // sixteen times when it backtracks. Main's pattern measured 82.7 ms per call at 16 000 and 1 319 ms at 64 000.
    expect(
      bigMs / Math.max(smallMs, 0.05),
      `16k=${smallMs.toFixed(3)}ms 64k=${bigMs.toFixed(3)}ms`,
    ).toBeLessThan(8);
  });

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
    const timings = await runInClientRuntime<
      { smallMs: number; bigMs: number; small: string; big: string }[]
    >(`
      const BATCH = 200;
      const small = "/a" + "/".repeat(16000) + "x";
      const big = "/a" + "/".repeat(64000) + "x";
      const smallTrimmed = activeLinkPathname(small);
      const bigTrimmed = activeLinkPathname(big);
      // Warm both sizes: a cold first call measures the JIT, not the algorithm.
      for (let index = 0; index < 20; index += 1) {
        activeLinkPathname(small);
        activeLinkPathname(big);
      }
      const time = (value) => {
        const started = performance.now();
        for (let index = 0; index < BATCH; index += 1) activeLinkPathname(value);
        return performance.now() - started;
      };
      return [{ smallMs: time(small), bigMs: time(big), small: smallTrimmed, big: bigTrimmed }];
    `);
    const [entry] = timings;
    expect(entry.small).toBe("/a" + "/".repeat(16_000) + "x");
    expect(entry.big).toBe("/a" + "/".repeat(64_000) + "x");
    expect(
      entry.smallMs,
      `16 000 slashes: ${entry.smallMs.toFixed(3)} ms for 200 calls`,
    ).toBeLessThan(2_000);
    expect(
      entry.bigMs / Math.max(entry.smallMs, 0.05),
      `16k=${entry.smallMs.toFixed(3)}ms 64k=${entry.bigMs.toFixed(3)}ms`,
    ).toBeLessThan(8);
  });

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
    const big = "/".repeat(64_000) + "a";
    expect(trimLeadingSlashes(small)).toBe("a");
    expect(trimLeadingSlashes(big)).toBe("a");
    for (let index = 0; index < 20; index += 1) {
      trimLeadingSlashes(small);
      trimLeadingSlashes(big);
    }
    const smallMs = batchOf(() => trimLeadingSlashes(small));
    const bigMs = batchOf(() => trimLeadingSlashes(big));
    expect(
      smallMs,
      `16 000 slashes: ${smallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    expect(
      bigMs / Math.max(smallMs, 0.05),
      `16k=${smallMs.toFixed(3)}ms 64k=${bigMs.toFixed(3)}ms`,
    ).toBeLessThan(8);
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
