import { describe, expect, it, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The constant folder is what catches a word assembled at run time ("ca" + "sino"), which the raw text never contains.
// It used to catch every failure and hand back no derived strings, so a file it could not analyze passed as clean.
// A file it can read but cannot analyze is now a review finding naming the file, not a pass and not a broken build.
vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("typescript")>();
  return {
    ...actual,
    default: { ...actual.default, createSourceFile: () => { throw new Error("analyzer failed"); } },
    createSourceFile: () => { throw new Error("analyzer failed"); },
  };
});

// Isolated from the other analyzer, so only the folder's own failure is under test.
vi.mock("../src/halal-core/scanner/dynamicConstructs.js", () => ({
  findDynamicConstructs: () => [],
}));

const { scanContentFiles } = await import("../src/halal-core/scanner/scanContent.js");
const { foldDerivedStrings } = await import("../src/halal-core/scanner/foldConstants.js");

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a file the constant folder cannot analyze", () => {
  it("is reported for review naming the file instead of passing as clean", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-fold-failure-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "pages", "page.vue"), '<script>const w = "ca" + "sino"</script>\n');

    const findings: { file: string; construct: string; snippet: string }[] = [];
    const results = scanContentFiles(root, root, new Set(), new Map(), undefined, findings);

    // The file is still scanned for what the scanner can read; the unseen part is what the finding says.
    expect(results.some((entry) => entry.file === "pages/page.vue")).toBe(true);
    expect(findings).toHaveLength(1);
    expect(findings[0].file).toBe("pages/page.vue");
    expect(findings[0].snippet).toContain("the string expressions could not be analyzed (analyzer failed)");
  }, 30_000);

  it("refuses when the caller takes no findings, because there is nowhere to report it", () => {
    expect(() => foldDerivedStrings("page.vue", '<script>const w = "ca" + "sino"</script>')).toThrow(
      /Cannot scan page\.vue: the string expressions could not be analyzed \(analyzer failed\)/,
    );
  });

  it("reports the failure to a caller that takes findings", () => {
    const failures: string[] = [];
    expect(foldDerivedStrings("page.vue", '<script>const w = "ca" + "sino"</script>', (m) => failures.push(m))).toEqual([]);
    expect(failures).toEqual(["the string expressions could not be analyzed (analyzer failed)"]);
  });
});
