import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { checkRuntimeBudgets, collectRuntimeMetrics, readRuntimeBudgets } from "../scripts/report-runtime-metrics.mjs";

// A size budget measured on something a browser never receives is not a budget. The ruler moved twice: on 2026-12-19
// off the source string (on main at 0e70fb4 the client runtime read 433,895 bytes raw and 101,537 gzipped as source
// against 189,277 and 60,414 minified), and on 2026-12-24 off re-minifying the source with esbuild, which is still a
// neighbour of the file: it read 191,625 raw and 61,303 gzipped where the chunk `resux build` wrote was 188,017 and
// 59,110. The metric is now read off the deployed chunk itself, `.output/public/__resux/chunks/runtime-client-*.mjs`,
// with the `.gz` and `.br` copies the build writes beside it. The caps were not moved by either change.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("the runtime budget measures what ships", () => {
  it("budgets the chunk a deploy serves, and keeps the source figure as a report", async () => {
    const metrics = await collectRuntimeMetrics();
    expect(metrics.generatedClientRuntimeGzipBytes).toBeGreaterThan(0);
    expect(metrics.generatedClientRuntimeSourceGzipBytes).toBeGreaterThan(0);
    // The metric has to be the deployed chunk, not the staging copy under .resux/client and not a re-minification of
    // the source: those are the neighbours this measurement has already been wrong about twice.
    expect(metrics.generatedClientRuntimeChunk).toMatch(/^\.output\/public\/__resux\/chunks\/runtime-client-.+\.mjs$/);
    expect(metrics.generatedMediaRuntimeChunk).toMatch(/^\.output\/public\/__resux\/chunks\/media-.+\.mjs$/);
    // Raw is the file on disk, gzip and brotli are the copies a deploy serves instead of it.
    expect(metrics.generatedClientRuntimeBytes).toBeGreaterThan(metrics.generatedClientRuntimeGzipBytes);
    expect(metrics.generatedClientRuntimeGzipBytes).toBeGreaterThan(metrics.generatedClientRuntimeBrotliBytes);
    expect(metrics.generatedClientRuntimeBrotliBytes).toBeGreaterThan(0);
    // Minification is what makes the chunk and the source different: a budget on the source number would be a budget on
    // bytes nobody downloads.
    expect(metrics.generatedClientRuntimeGzipBytes).toBeLessThan(metrics.generatedClientRuntimeSourceGzipBytes);
    expect(metrics.generatedResumeBootstrapGzipBytes).toBeLessThan(metrics.generatedResumeBootstrapSourceGzipBytes);
    // The media runtime is measured on the minified artifact too, or its budget guards a string nobody downloads.
    expect(metrics.generatedMediaRuntimeGzipBytes).toBeLessThan(metrics.generatedMediaRuntimeSourceGzipBytes);
    // collectRuntimeMetrics packs this tree, installs the tarball into a scratch app and builds it, because the chunk a
    // deploy serves is the one the installed package writes. That is an npm install plus a full build, not a unit test:
    // on the Windows runner it took longer than the old two-minute ceiling and the test timed out measuring, so the
    // ceiling is set for the work rather than for a machine. A genuine hang still reports as a timeout, later.
  }, 900_000);

  // The resume bootstrap is inlined into the page unminified, so the minified copy this budget used to measure was an
  // artifact nobody downloads: on 2026-12-22 a change grew the served inline script past the 14,720 B cap while this
  // check stayed green, and only npm run test:perf - the same cap, measured in Chrome on the served page - went red.
  // The budget now measures the served script, and the two files that carry the cap have to agree, so a change cannot
  // pass one ruler and fail the other.
  it("budgets the inline resume bootstrap a page serves, and agrees with the perf gate's cap", async () => {
    const [metrics, budgets] = await Promise.all([collectRuntimeMetrics(), readRuntimeBudgets()]);
    const resume = await import("../dist/runtime/resume.js");
    const served = resume.getStaticResumeBootstrapSource(true, false, true);
    expect(metrics.generatedResumeBootstrapBytes).toBe(Buffer.byteLength(served));
    expect(metrics.generatedResumeBootstrapGzipBytes).toBe(gzipSync(served).byteLength);
    // Unminified is bigger than the minified copy: if this flips, the metric went back to the minified ruler.
    expect(metrics.generatedResumeBootstrapBytes).toBeGreaterThan(metrics.generatedResumeBootstrapMinifiedBytes);
    const perf = JSON.parse(await readFile(path.join(rootDir, "perf-budgets.json"), "utf8"));
    expect(perf.inlineBootstrapRawBytes).toBe(budgets.generatedResumeBootstrapBytes);
    expect(perf.inlineBootstrapGzipBytes).toBe(budgets.generatedResumeBootstrapGzipBytes);
    expect(metrics.generatedResumeBootstrapBytes).toBeLessThanOrEqual(budgets.generatedResumeBootstrapBytes);
    expect(metrics.generatedResumeBootstrapGzipBytes).toBeLessThanOrEqual(budgets.generatedResumeBootstrapGzipBytes);
    // Same reason as the first test: the metrics here come from the same pack-install-build.
  }, 900_000);

  it("holds the caps at their real values, not the temporary raises", async () => {
    const budgets = await readRuntimeBudgets();
    expect(budgets.generatedClientRuntimeGzipBytes).toBe(63000);
    // The raw ceiling is not in this file: perf-budgets.json owns it, because the perf gate measures the same chunk
    // through the network and the two files used to hold 190,000 and 196,500 for one number. This asserts the reader
    // takes it from the owner, so a future edit that re-adds a local copy fails here.
    const perfBudgets = JSON.parse(await readFile(path.join(rootDir, "perf-budgets.json"), "utf8"));
    // Both sides checked as numbers: without that, this passes as undefined === undefined the day the key is removed
    // from both files, which is a guard that reports success when nothing is budgeted at all.
    expect(typeof perfBudgets.shippedChunkRawBytes).toBe("number");
    expect(typeof budgets.generatedClientRuntimeBytes).toBe("number");
    expect(budgets.generatedClientRuntimeBytes).toBe(perfBudgets.shippedChunkRawBytes);
    expect(Object.hasOwn(JSON.parse(await readFile(path.join(rootDir, "runtime-size-budget.json"), "utf8")), "generatedClientRuntimeBytes")).toBe(false);
    // 14,900 since 2026-12-22: clearing the early-interaction ceiling timer on both paths costs 95 B, measured at
    // 14,786 B. A raise is a decision with a measurement behind it, so it lands in the change that needs it.
    // 14,960 since 2026-12-28: the resume marker costs +358 B raw (14,574 -> 14,932); the gzip cap does not move.
    // 15,590 since 2026-12-30: the click-hold rule costs +607 B raw over main (14,933 -> 15,540 measured on the served
    // inline script), because a held click has to be released rather than swallowed, dropped when another listener
    // cancels it or a same-document navigation supersedes it, navigated natively when the router will not take it, and
    // never taken at all when the link carries its own navigation intent or a modifier. The cap carries 50 B of room
    // above that measurement; the gzip cap does not move. This figure is deliberately a literal: it is the one place a raise has to
    // be written down by a person, and deriving it from the budget file would make it agree with itself.
    // 16,700 since 2026-12-31: a lazy managed image no longer counts as immediate client work, so the bootstrap
    // watches it and loads the runtime when it approaches the viewport instead of with the document. Measured
    // +1,063 B raw on both variants (15,540 to 16,603 deferred, 6,926 to 7,989 plain); the gzip cap does not move.
    expect(budgets.generatedResumeBootstrapBytes).toBe(16700);
    expect(budgets.generatedResumeBootstrapGzipBytes).toBe(5280);
  });

  it.each([NaN, Number.POSITIVE_INFINITY, 0, -1])("does not pass an invalid byte measurement (%s)", (actual) => {
    expect(checkRuntimeBudgets({ generatedClientRuntimeBytes: actual }, { generatedClientRuntimeBytes: 100 }))
      .toEqual(["generatedClientRuntimeBytes: metric must be a positive finite integer"]);
  });

  it("rejects an empty or partial production budget rather than silently measuring less", () => {
    expect(checkRuntimeBudgets({}, {}, ["generatedClientRuntimeBytes"]))
      .toEqual(["generatedClientRuntimeBytes: required budget is missing"]);
  });

  it("reads the budget file the script actually loads", async () => {
    const raw = JSON.parse(await readFile(path.join(rootDir, "runtime-size-budget.json"), "utf8"));
    expect(raw.generatedClientRuntimeGzipBytes).toBe(63000);
  });
});
