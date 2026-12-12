import { appendFileSync, readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";

/**
 * Merging a parent's style onto a child's root used `/;?\s*$/` to strip the parent's trailing separator: an optional
 * semicolon followed by optional whitespace at the end of the string. It is not anchored at the start, so at every
 * position the engine consumes the whole remaining whitespace run and then fails the end anchor: quadratic in the
 * length of the run, over the whole `\s` set rather than a single code point.
 *
 * It appeared twice: `src/runtime/index.ts` for the server render and `src/runtime/client-source/part-09.ts` for the
 * client copy that ships as text. Both now trim the trailing whitespace with `trimEnd`, which strips exactly the set
 * `\s` matched, and then drop the one semicolon that can be left in front of it.
 *
 * The server twin is the one the guard's ratio sweep cannot reach, because that sweep reads the client runtime and the
 * media chunk only. So it gets its own equivalence proof here, lifted out of `src/runtime/index.ts` by hand, over the
 * same frozen rows as the client scan.
 *
 * The oracle is frozen, not live. `tests/fixtures/whitespace-tail-cases.json` holds rows generated from origin/main at
 * f0863246ab18c398e24b964d7b92298c6a6273ec, because SonarCloud scans test files here and a copy of the pattern would
 * put a fresh S8786 on new code.
 */

const clientSource = getClientRuntimeSource();
const serverPath = new URL("../src/runtime/index.ts", import.meta.url);

type Row = { value: string; trimmed: string };
const table = JSON.parse(
  readFileSync(
    new URL("./fixtures/whitespace-tail-cases.json", import.meta.url),
    "utf8",
  ),
) as { source: string; alphabet: string[]; rows: Row[] };

/**
 * Cuts a named function's text out of a source file. Line endings are normalised first: windows-latest checks the
 * repository out with CRLF, and a `\n`-anchored search for the closing brace finds nothing there.
 */
function extractFunctionText(source: string, scanName: string): string {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.indexOf(`function ${scanName}(`);
  expect(start, `no function ${scanName} in the source`).toBeGreaterThan(-1);
  const end = text.indexOf("\n}\n", start);
  expect(end, `${scanName} has no end`).toBeGreaterThan(start);
  return text.slice(start, end + 3);
}

/** The scan as it ships in the client runtime, lifted out of the chunk's own text rather than re-implemented here. */
function shippedClientScan(): (value: string) => string {
  const window = new Window({ url: "http://localhost/" });
  window.eval(extractFunctionText(clientSource, "trimClientTrailingSemicolonAndSpace"));
  return window.eval("trimClientTrailingSemicolonAndSpace") as (
    value: string,
  ) => string;
}

/**
 * The server twin, lifted out of `src/runtime/index.ts`. The type annotations are stripped only so the text can run in
 * a plain window; nothing else about the function is changed.
 */
function shippedServerScan(): (value: string) => string {
  const text = extractFunctionText(
    readFileSync(serverPath, "utf8"),
    "trimRuntimeTrailingSemicolonAndSpace",
  )
    .replace(/: number/g, "")
    .replace(/: boolean/g, "")
    .replace(/: string/g, "");
  const window = new Window({ url: "http://localhost/" });
  window.eval(text);
  return window.eval("trimRuntimeTrailingSemicolonAndSpace") as (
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

const bestOfThree = (run: () => void, limitMs: number): number =>
  Math.min(batchOf(run, limitMs), batchOf(run, limitMs), batchOf(run, limitMs));

/**
 * Nanoseconds per input byte for one call, from a batch of `BATCH` calls. This is the shape a scan has and a
 * backtracking pattern does not, and it needs no denominator from a second input size: linear trimming measures about
 * 0.5 ns/byte on the "spaces then x" shape at any size, the pattern this file replaced measured 5 161 at 16k and 41 594
 * at 128k. An early stop inside `batchOf` reports the limit rather than the true cost, which is still far above the
 * bound, so the measurement errs toward failing rather than passing.
 */
const perByteOf = (run: () => void, byteLength: number, limitMs: number): number =>
  (bestOfThree(run, limitMs) / BATCH) * 1e6 / byteLength;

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

/** Prints a timing line and, in CI, emits it as a workflow command so the number is readable on the check run. */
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

describe("the whitespace tail trim is a scan, not a backtracking pattern", () => {
  it("covers the whitespace alphabet the pattern matched, with the two near-misses as controls", () => {
    expect(table.alphabet).toEqual(
      expect.arrayContaining([
        "U+00A0",
        "U+1680",
        "U+2000",
        "U+2005",
        "U+200A",
        "U+2028",
        "U+2029",
        "U+202F",
        "U+205F",
        "U+3000",
        "U+FEFF",
        "U+200B",
        "U+180E",
      ]),
    );
  });

  it(`returns what the pattern returned for all ${table.rows.length} frozen cases, client scan`, () => {
    const scan = shippedClientScan();
    for (const row of table.rows) {
      expect(scan(row.value), JSON.stringify(row.value.slice(0, 30))).toBe(
        row.trimmed,
      );
    }
  });

  it(`returns what the pattern returned for all ${table.rows.length} frozen cases, server scan`, () => {
    const scan = shippedServerScan();
    for (const row of table.rows) {
      expect(scan(row.value), JSON.stringify(row.value.slice(0, 30))).toBe(
        row.trimmed,
      );
    }
  });

  it("finds the same function text in a CRLF checkout as in an LF one", () => {
    // windows-latest checks the repository out with CRLF. Without the normalisation in extractFunctionText the
    // closing-brace search returns -1 there, which is exactly how the first CI run on this file failed.
    const lf = readFileSync(serverPath, "utf8");
    const crlf = lf.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    expect(crlf.includes("\r\n"), "the synthetic copy has no CRLF").toBe(true);
    const fromLf = extractFunctionText(lf, "trimRuntimeTrailingSemicolonAndSpace");
    const fromCrlf = extractFunctionText(
      crlf,
      "trimRuntimeTrailingSemicolonAndSpace",
    );
    expect(fromCrlf).toBe(fromLf);
    expect(fromLf).toContain("function trimRuntimeTrailingSemicolonAndSpace(");
    expect(fromLf).toContain("trimEnd()");
  });

  it("leaves no call site on the old shape, in the client runtime or the server runtime", () => {
    const serverSource = readFileSync(serverPath, "utf8");
    expect(
      clientSource.includes(";?\\s*$"),
      "the client runtime still carries the backtracking whitespace pattern",
    ).toBe(false);
    expect(
      serverSource.includes(";?\\s*$"),
      "src/runtime/index.ts still carries the backtracking whitespace pattern",
    ).toBe(false);
    expect(
      clientSource.includes("function trimClientTrailingSemicolonAndSpace("),
      "the client runtime lost its scan",
    ).toBe(true);
    expect(
      serverSource.includes("function trimRuntimeTrailingSemicolonAndSpace("),
      "the server runtime lost its scan",
    ).toBe(true);
  });

  it("stays flat on a long whitespace run in both scans", () => {
    const clientScan = shippedClientScan();
    const serverScan = shippedServerScan();
    // "run then x": the run cannot reach the end anchor, which is where the old pattern exploded. Only the runaway
    // bound belongs on this shape, and it is measured first, so a regression reports a number in seconds instead of
    // dragging the 128 000 leg through a quadratic pattern.
    const runaway = "color: red" + " ".repeat(16_000) + "x";
    expect(clientScan(runaway)).toBe(runaway);
    expect(serverScan(runaway)).toBe(runaway);
    warmUp(() => clientScan(runaway), 500);
    warmUp(() => serverScan(runaway), 500);
    const clientRunawayMs = batchOf(() => clientScan(runaway), 2_000);
    const serverRunawayMs = batchOf(() => serverScan(runaway), 2_000);
    expect(
      clientRunawayMs,
      `client run-then-x shape: ${clientRunawayMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    expect(
      serverRunawayMs,
      `server run-then-x shape: ${serverRunawayMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    // The same shape, measured per input byte so the bound does not depend on how fast the runner is. Linear trimming
    // sits near 0.5 ns/byte here; the backtracking pattern measured 5 161 ns/byte at this size, four orders of magnitude
    // away, where the ratio assertion this replaces separated 8 from 20.
    const clientRunawayPerByte = perByteOf(() => clientScan(runaway), runaway.length, 3_000);
    const serverRunawayPerByte = perByteOf(() => serverScan(runaway), runaway.length, 3_000);
    reportTiming(
      "whitespace tail scan cost (client)",
      `whitespace tail scan cost (client): run-then-x 16k=${clientRunawayPerByte.toFixed(3)} ns/byte`,
    );
    reportTiming(
      "whitespace tail scan cost (server)",
      `whitespace tail scan cost (server): run-then-x 16k=${serverRunawayPerByte.toFixed(3)} ns/byte`,
    );
    expect(
      clientRunawayPerByte,
      `client run-then-x 16k: ${clientRunawayPerByte.toFixed(3)} ns/byte over ${runaway.length} bytes`,
    ).toBeLessThan(500);
    expect(
      serverRunawayPerByte,
      `server run-then-x 16k: ${serverRunawayPerByte.toFixed(3)} ns/byte over ${runaway.length} bytes`,
    ).toBeLessThan(500);
    // "run at the end": the scan walks the whole run, so this is the shape that carries real work and the ratio.
    const small = "color: red" + " ".repeat(16_000);
    const big = "color: red" + " ".repeat(128_000);
    expect(clientScan(small)).toBe("color: red");
    expect(serverScan(small)).toBe("color: red");
    warmUp(() => clientScan(small), 500);
    warmUp(() => serverScan(small), 500);
    const clientSmallMs = bestOfThree(() => clientScan(small), 2_000);
    const serverSmallMs = bestOfThree(() => serverScan(small), 2_000);
    expect(
      clientSmallMs,
      `client run-at-end 16 000 spaces: ${clientSmallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    expect(
      serverSmallMs,
      `server run-at-end 16 000 spaces: ${serverSmallMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(2_000);
    // The 128 000 leg only once the small one has proved the implementation is affordable.
    expect(clientScan(big)).toBe("color: red");
    expect(serverScan(big)).toBe("color: red");
    warmUp(() => clientScan(big), 500);
    warmUp(() => serverScan(big), 500);
    const clientBigMs = bestOfThree(() => clientScan(big), 9_000);
    const serverBigMs = bestOfThree(() => serverScan(big), 9_000);
    expect(
      clientBigMs,
      `client run-at-end 128 000 spaces: ${clientBigMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(9_000);
    expect(
      serverBigMs,
      `server run-at-end 128 000 spaces: ${serverBigMs.toFixed(3)} ms for ${BATCH} calls`,
    ).toBeLessThan(9_000);
    // The growth from 16k to 128k is reported and not asserted. On an idle box it is 8.0, the input ratio, because the
    // scan is linear; on a loaded one the big leg absorbs scheduler stall the small leg does not, so the same code reads
    // 19.77 on a box whose small leg is 1.69 ms and 92.81 on the Windows runner, where it failed. It measures the runner,
    // not the implementation, and the old pattern passes it anyway: on the run-at-end shape it measures about 8x. The
    // per-byte check on the run-then-x shape above is what separates a scan from a pattern.
    const clientGrowth = clientBigMs / Math.max(clientSmallMs, 0.05);
    reportTiming(
      "whitespace tail scan growth (client)",
      `whitespace tail scan growth (client), reported not asserted: 16k=${clientSmallMs.toFixed(3)}ms 128k=${clientBigMs.toFixed(3)}ms ratio=${clientGrowth.toFixed(2)}x`,
    );
    const serverGrowth = serverBigMs / Math.max(serverSmallMs, 0.05);
    reportTiming(
      "whitespace tail scan growth (server)",
      `whitespace tail scan growth (server), reported not asserted: 16k=${serverSmallMs.toFixed(3)}ms 128k=${serverBigMs.toFixed(3)}ms ratio=${serverGrowth.toFixed(2)}x`,
    );
  }, 60_000);
});
