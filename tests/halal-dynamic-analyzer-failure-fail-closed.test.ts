import { describe, expect, it, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The dynamic-construct check is what flags code that builds text the scanner cannot compute (eval, new Function,
// atob on a run-time value). It used to catch every failure and hand back no findings, so a file it could not analyze
// passed as if it held nothing. A file it can read but cannot analyze is now a review finding naming the file.
vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("typescript")>();
  return {
    ...actual,
    default: { ...actual.default, createSourceFile: () => { throw new Error("analyzer failed"); } },
    createSourceFile: () => { throw new Error("analyzer failed"); },
  };
});

// Isolated from the other analyzer, so only the construct check's own failure is under test.
vi.mock("../src/halal-core/scanner/foldConstants.js", () => ({
  foldDerivedStrings: () => [],
}));

const { scanContentFiles } = await import("../src/halal-core/scanner/scanContent.js");
const { findDynamicConstructs } = await import("../src/halal-core/scanner/dynamicConstructs.js");

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a file the dynamic-construct check cannot analyze", () => {
  it("is reported for review naming the file instead of passing as clean", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-construct-failure-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "pages", "page.vue"), "<script>eval(atob(input))</script>\n");

    // The construct findings are collected only when a caller asks for them, which the project scan does.
    const findings: { file: string; construct: string; snippet: string }[] = [];
    const results = scanContentFiles(root, root, new Set(), new Map(), undefined, findings);

    expect(results.some((entry) => entry.file === "pages/page.vue")).toBe(true);
    expect(findings).toHaveLength(1);
    expect(findings[0].file).toBe("pages/page.vue");
    expect(findings[0].snippet).toContain("the code could not be analyzed for run-time-built strings (analyzer failed)");
  }, 30_000);

  it("refuses when the caller takes no findings, because there is nowhere to report it", () => {
    expect(() => findDynamicConstructs("page.vue", "<script>eval(atob(input))</script>")).toThrow(
      /Cannot scan page\.vue: the code could not be analyzed for run-time-built strings \(analyzer failed\)/,
    );
  });

  it("reports the failure to a caller that takes findings", () => {
    const failures: string[] = [];
    expect(findDynamicConstructs("page.vue", "<script>eval(atob(input))</script>", (m) => failures.push(m))).toEqual([]);
    expect(failures).toEqual(["the code could not be analyzed for run-time-built strings (analyzer failed)"]);
  });
});
