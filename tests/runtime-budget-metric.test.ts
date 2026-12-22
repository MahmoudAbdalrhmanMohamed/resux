import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { checkRuntimeBudgets, collectRuntimeMetrics, readRuntimeBudgets } from "../scripts/report-runtime-metrics.mjs";

// A size budget measured on the source string is measuring something nobody ships: on main at 0e70fb4 the client
// runtime reads 433,895 bytes raw and 101,537 gzipped as source, and 189,277 raw and 60,414 gzipped once the build's
// own minifier has been over it. The budget therefore has to be the minified artifact, and the caps that were raised
// in 2026-12-11 only to stop the old metric tripping go back to their real values.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("the runtime budget measures what ships", () => {
  it("budgets the minified client runtime, and keeps the source figure as a report", async () => {
    const metrics = await collectRuntimeMetrics();
    expect(metrics.generatedClientRuntimeGzipBytes).toBeGreaterThan(0);
    expect(metrics.generatedClientRuntimeSourceGzipBytes).toBeGreaterThan(0);
    // Minification is what makes the two different: a budget on the source number would be a budget on bytes nobody
    // downloads.
    expect(metrics.generatedClientRuntimeGzipBytes).toBeLessThan(metrics.generatedClientRuntimeSourceGzipBytes);
    expect(metrics.generatedResumeBootstrapGzipBytes).toBeLessThan(metrics.generatedResumeBootstrapSourceGzipBytes);
    // The media runtime is measured on the minified artifact too, or its budget guards a string nobody downloads.
    expect(metrics.generatedMediaRuntimeGzipBytes).toBeLessThan(metrics.generatedMediaRuntimeSourceGzipBytes);
  }, 120_000);

  // The resume bootstrap is inlined into the page unminified, so the minified copy this budget used to measure was an
  // artifact nobody downloads: on 2026-12-22 a change grew the served inline script past the 14,720 B cap while this
  // check stayed green, and only npm run test:perf - the same cap, measured in Chrome on the served page - went red.
  // The budget now measures the served script, and the two files that carry the cap have to agree, so a change cannot
  // pass one ruler and fail the other.
  it("budgets the inline resume bootstrap a page serves, and agrees with the perf gate's cap", async () => {
    const [metrics, budgets] = await Promise.all([collectRuntimeMetrics(), readRuntimeBudgets()]);
    const resume = await import("../dist/runtime/resume.js");
    const served = resume.getStaticResumeBootstrapSource(true);
    expect(metrics.generatedResumeBootstrapBytes).toBe(Buffer.byteLength(served));
    expect(metrics.generatedResumeBootstrapGzipBytes).toBe(gzipSync(served).byteLength);
    // Unminified is bigger than the minified copy: if this flips, the metric went back to the minified ruler.
    expect(metrics.generatedResumeBootstrapBytes).toBeGreaterThan(metrics.generatedResumeBootstrapMinifiedBytes);
    const perf = JSON.parse(await readFile(path.join(rootDir, "perf-budgets.json"), "utf8"));
    expect(perf.inlineBootstrapRawBytes).toBe(budgets.generatedResumeBootstrapBytes);
    expect(perf.inlineBootstrapGzipBytes).toBe(budgets.generatedResumeBootstrapGzipBytes);
    expect(metrics.generatedResumeBootstrapBytes).toBeLessThanOrEqual(budgets.generatedResumeBootstrapBytes);
    expect(metrics.generatedResumeBootstrapGzipBytes).toBeLessThanOrEqual(budgets.generatedResumeBootstrapGzipBytes);
  }, 120_000);

  it("holds the caps at their real values, not the temporary raises", async () => {
    const budgets = await readRuntimeBudgets();
    expect(budgets.generatedClientRuntimeGzipBytes).toBe(63000);
    // 14,900 since 2026-12-22: clearing the early-interaction ceiling timer on both paths costs 95 B, measured at
    // 14,786 B. A raise is a decision with a measurement behind it, so it lands in the change that needs it.
    expect(budgets.generatedResumeBootstrapBytes).toBe(14900);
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
