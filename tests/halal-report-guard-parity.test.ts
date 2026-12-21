import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";
import { enforceBuildReportGuard, enforceDeploymentGuard, enforcePreviewGuard, enforceProductionServerGuard } from "../src/halal-core/enforce.js";
import { generateReportChecksum, generateReportSignature } from "../src/halal-core/report/signReport.js";
import {
  UNSCANNED_MARKER_FILE,
  writeUnscannedMarker,
} from "../src/halal-core/report/unscannedMarker.js";

// The CLI start path (`resux start`, `resux preview`) and the programmatic handler used to disagree: a build
// made without RESUX_HALAL_REPORT_SIGNING_SECRET was refused at cold start by the CLI, which took every route
// down with a platform error, while the same artifact served fine through the handler. These tests pin the
// answer for one artifact and one environment to be the same on both paths, and pin the shape that makes the
// guard safe to keep: the only thing that may make it tolerant is a named decision by the operator, never a
// property of the artifact under inspection.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const SECRET = "resux-parity-report-secret-at-least-32-characters";
const OPT_IN = "RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT";

describe("the Halal report guard answers the same at start as at build", () => {
  let tempDir: string;
  let outDir: string;
  const originalEnv = { ...process.env };

  const reportPath = () => path.join(outDir, "halal-report.json");

  const logged = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => String(call[0])).join("\n");

  const reportBody = (overrides: Record<string, unknown>) => ({
    status: "allowed",
    riskLevel: "low",
    categories: [],
    confidence: 1,
    reasons: [],
    matchedFiles: [],
    matchedSnippets: [],
    recommendedAction: "None",
    createdDate: new Date().toISOString(),
    ...overrides,
  });

  const writeSignedReport = async (overrides: Record<string, unknown>) => {
    const report = reportBody(overrides);
    await writeFile(reportPath(), JSON.stringify({ ...report, signature: generateReportChecksum(report) }), "utf8");
  };

  // A report the build made with a secret: nothing in a process without that secret can check it either way.
  const writeHmacReport = async (overrides: Record<string, unknown>) => {
    const report = reportBody(overrides);
    await writeFile(reportPath(), JSON.stringify({ ...report, signature: generateReportSignature(report, SECRET) }), "utf8");
  };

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
    delete process.env[OPT_IN];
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

  it("refuses an unauthenticated report when start has a secret, and says the report is not authenticated", async () => {
    await enforceBuildGuard(tempDir, outDir);
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("The report is not authenticated");
    expect(errors).toContain("plain sha256 checksum");
    expect(errors).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    // A checksum report is not a report "signed with a different secret": nothing was signed at all.
    expect(errors).not.toContain("signed with a different");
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

  it("reads the require-authenticated flag the same way everywhere and fails closed", async () => {
    await enforceBuildGuard(tempDir, outDir); // checksum report: not authenticated
    for (const value of ["1", "TRUE", "yes", "typo"]) {
      process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED = value;
      expect(() => enforcePreviewGuard(outDir), `flag=${value}`).toThrow(ExitCalled);
      expect(() => enforceProductionServerGuard(outDir), `flag=${value}`).toThrow(ExitCalled);
    }
    for (const value of ["", "false", "0"]) {
      process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED = value;
      expect(() => enforcePreviewGuard(outDir), `flag=${JSON.stringify(value)}`).not.toThrow();
    }
  });

  it("refuses a report edited after the build when start has the same secret", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
    await enforceBuildGuard(tempDir, outDir);
    await editReport((report) => {
      report.recommendedAction = "None, edited after the build";
    });

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("modified after the build");
  });

  it("refuses a blocked report at start", async () => {
    await writeSignedReport({ status: "blocked", reasons: ["policy"] });
    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("blocked");
  });

  it("refuses an expired report at start", async () => {
    const expired = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    await writeSignedReport({ createdDate: expired });
    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("expired");
  });

  it("refuses an unauthenticated report at deploy", async () => {
    await enforceBuildGuard(tempDir, outDir); // checksum report
    expect(() => enforceDeploymentGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("Deployment rejected");
    expect(logged(vi.mocked(console.error))).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
  });

  it("keeps the build guard after every pass that can rewrite the report", async () => {
    const cli = await readFile(path.join(process.cwd(), "src/cli.ts"), "utf8");
    const hook = cli.indexOf('callHook("build:finished"');
    const builtOutput = cli.indexOf("await enforceBuiltOutputGuard(appRoot, outDir");
    const reportGuard = cli.indexOf("enforceBuildReportGuard(outDir);");
    expect(hook).toBeGreaterThan(-1);
    expect(builtOutput).toBeGreaterThan(hook);
    expect(reportGuard).toBeGreaterThan(builtOutput);
  });

  it("passes the build guard on the artifact the build just wrote", async () => {
    await enforceBuildGuard(tempDir, outDir);
    expect(() => enforceBuildReportGuard(outDir)).not.toThrow();
  });

  // Deleting the report is the cheapest way past a verdict, so a missing report is never tolerated silently.
  it("refuses a missing report that no build recorded as never scanned", () => {
    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("report file is missing");
    expect(errors).toContain("removed after the build");
  });

  it("serves an artifact that records it was never scanned, and says no policy check was made", async () => {
    await writeUnscannedMarker(outDir, "buildProject (build)");

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(() => enforceProductionServerGuard(outDir)).not.toThrow();

    const warnings = logged(vi.mocked(console.warn));
    expect(warnings).toContain("never scanned");
    expect(warnings).toContain(UNSCANNED_MARKER_FILE);
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it("refuses a never-scanned artifact when this process authenticates reports", async () => {
    await writeUnscannedMarker(outDir, "buildProject (build)");
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain(UNSCANNED_MARKER_FILE);
    expect(errors).toContain("never ran the Halal report pass");
  });

  it("refuses a missing report when the build's markdown sibling is still there", async () => {
    await writeUnscannedMarker(outDir, "buildProject (build)");
    await writeFile(path.join(outDir, "halal-report.md"), "# ResuxJS Halal Core Security Report\n", "utf8");

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("removed after the build");
  });

  // An HMAC report with no secret available is unverifiable, not tampered with. That is the outage case, and
  // the escape hatch is a person deciding to serve something nothing can check, by name.
  it("refuses an HMAC report this process has no secret for, and names the opt-in", async () => {
    await writeHmacReport({ status: "allowed" });

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("signed with an HMAC");
    expect(errors).toContain(`${OPT_IN}=true`);
    expect(errors).not.toContain("modified after the build");
  });

  it("serves an unverifiable HMAC report only when the operator opts in with the word true", async () => {
    await writeHmacReport({ status: "allowed" });

    for (const value of ["1", "yes", "typo", ""]) {
      process.env[OPT_IN] = value;
      expect(() => enforcePreviewGuard(outDir), `opt-in=${JSON.stringify(value)}`).toThrow(ExitCalled);
    }

    process.env[OPT_IN] = "TRUE";
    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(() => enforceProductionServerGuard(outDir)).not.toThrow();
    const warnings = logged(vi.mocked(console.warn));
    expect(warnings).toContain("cannot be verified");
    expect(warnings).toContain(OPT_IN);
  });

  it("does not let the opt-in excuse a checksum report that was modified", async () => {
    await enforceBuildGuard(tempDir, outDir);
    await editReport((report) => {
      report.recommendedAction = "None, edited after the build";
    });
    process.env[OPT_IN] = "true";

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("modified after the build");
  });

  it("reads a blocked verdict however the status is spelled, with the checksum recomputed", async () => {
    await writeSignedReport({ status: " Blocked ", reasons: ["policy"] });

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("blocked");
  });

  it("refuses a status this framework does not write instead of reading it as allowed", async () => {
    await writeSignedReport({ status: "allow" });
    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("does not write");

    await writeSignedReport({ status: ["blocked"] });
    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("does not write");
  });

  it("refuses a blocked verdict at deploy however it is spelled", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
    await writeHmacReport({ status: "BLOCKED", reasons: ["policy"] });

    expect(() => enforceDeploymentGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("blocked");
  });

  it("refuses a blocked report even when nothing here can check its signature, or the opt-in is set", async () => {
    await writeHmacReport({ status: "blocked", reasons: ["policy"] });
    process.env[OPT_IN] = "true";

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("blocked");
  });
});
