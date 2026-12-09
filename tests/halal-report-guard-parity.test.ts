import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  enforceBuildGuard,
  enforceBuildReportGuard,
  enforcePreviewGuard,
  enforceProductionServerGuard,
} from "../src/halal-core/enforce.js";

// The CLI start path (`resux start`, `resux preview`) and the programmatic handler used to disagree: a build
// made without RESUX_HALAL_REPORT_SIGNING_SECRET was refused at cold start by the CLI, which took every route
// down with a platform error, while the same artifact served fine through the handler. These tests pin the
// answer for one artifact and one environment to be the same on both paths, and pin that the guard still
// refuses a report that was modified after the build.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const SECRET = "resux-parity-report-secret-at-least-32-characters";

describe("the Halal report guard answers the same at start as at build", () => {
  let tempDir: string;
  let outDir: string;
  const originalEnv = { ...process.env };

  const reportPath = () => path.join(outDir, "halal-report.json");

  const logged = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => String(call[0])).join("\n");

  const editReport = async (mutate: (report: Record<string, unknown>) => void) => {
    const report = JSON.parse(await readFile(reportPath(), "utf8"));
    mutate(report);
    await writeFile(reportPath(), JSON.stringify(report), "utf8");
  };

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-parity-"));
    outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("serves a build made without the secret on both start paths, and says the report is not authenticated", async () => {
    await enforceBuildGuard(tempDir, outDir);
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET; // start is a new process without it

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(() => enforceProductionServerGuard(outDir)).not.toThrow();

    const warnings = logged(vi.mocked(console.warn));
    expect(warnings).toContain("unauthenticated checksum");
    expect(warnings).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it("still refuses a report edited after the build, on both start paths, with no secret configured", async () => {
    await enforceBuildGuard(tempDir, outDir);
    await editReport((report) => {
      report.recommendedAction = "None, edited after the build";
    });
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("modified after the build");
    expect(errors).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
  });

  it("refuses an unauthenticated report when start has a secret, and names the variable to set", async () => {
    await enforceBuildGuard(tempDir, outDir);
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("made without RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(errors).toContain("unauthenticated checksum");
    expect(errors).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(errors).toContain("for the build and for start");
  });

  it("serves an authenticated report signed with the same secret, without the unauthenticated warning", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
    await enforceBuildGuard(tempDir, outDir);

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(() => enforceProductionServerGuard(outDir)).not.toThrow();
    expect(logged(vi.mocked(console.warn))).not.toContain("unauthenticated");
  });

  it("fails the build when the report it wrote no longer verifies, instead of failing at process start", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
    await enforceBuildGuard(tempDir, outDir);
    await editReport((report) => {
      report.status = "allowed";
      report.createdDate = new Date(0).toISOString();
    });

    expect(() => enforceBuildReportGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("Build failed");
    expect(errors).toContain("instead of at process start");
  });

  it("passes the build guard on the artifact the build just wrote", async () => {
    await enforceBuildGuard(tempDir, outDir);
    expect(() => enforceBuildReportGuard(outDir)).not.toThrow();
  });
});
