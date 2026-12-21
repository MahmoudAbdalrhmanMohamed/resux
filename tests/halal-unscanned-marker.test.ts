import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProject } from "resuxjs/compiler";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";
import { enforcePreviewGuard } from "../src/halal-core/enforce.js";
import {
  UNSCANNED_MARKER_FILE,
  readUnscannedMarker,
} from "../src/halal-core/report/unscannedMarker.js";

// The compiler API builds an app without the Halal report pass, and that is a documented way to build. Such an
// artifact has to start, and it has to be distinguishable from an artifact whose report was deleted: the build
// records the fact in the artifact, and the start guard refuses a missing report that carries no such record.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const logged = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => String(call[0])).join("\n");

describe("an artifact built without the Halal report pass", () => {
  let root: string;
  let outDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "resux-unscanned-"));
    outDir = path.join(root, ".resux");
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "unscanned-app", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>fresh bread recipes</main></template>\n");
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
    delete process.env.RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("records that it was never scanned, and start serves it saying no policy check was made", async () => {
    await buildProject(root);

    const marker = readUnscannedMarker(outDir);
    expect(marker?.writtenBy).toContain("buildProject");

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    const warnings = logged(vi.mocked(console.warn));
    expect(warnings).toContain("never scanned");
    expect(warnings).toContain(UNSCANNED_MARKER_FILE);
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  }, 120_000);

  it("clears a report left by an earlier build in the same directory", async () => {
    await buildProject(root);
    // A report from an earlier build is verified against this artifact unless this build replaces it, and its
    // markdown sibling would refuse a legitimately unscanned one.
    await writeFile(path.join(outDir, "halal-report.json"), JSON.stringify({ status: "allowed" }), "utf8");
    await writeFile(path.join(outDir, "halal-report.md"), "# earlier build\n", "utf8");

    await buildProject(root);

    expect(readUnscannedMarker(outDir)).toBeDefined();
    expect(existsSync(path.join(outDir, "halal-report.json"))).toBe(false);
    expect(existsSync(path.join(outDir, "halal-report.md"))).toBe(false);
    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(logged(vi.mocked(console.warn))).toContain("never scanned");
  }, 120_000);

  it("stops being an unscanned artifact once a build writes a report", async () => {
    await buildProject(root);
    expect(readUnscannedMarker(outDir)).toBeDefined();

    await enforceBuildGuard(root, outDir);

    expect(readUnscannedMarker(outDir)).toBeUndefined();
    const report = JSON.parse(await readFile(path.join(outDir, "halal-report.json"), "utf8"));
    expect(report.status).toBe("allowed");
    expect(report.signature).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(logged(vi.mocked(console.warn))).toContain("unauthenticated checksum");
  }, 120_000);
});
