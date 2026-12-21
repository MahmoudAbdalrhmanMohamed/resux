import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";
import { enforcePreviewGuard, enforceProductionServerGuard } from "../src/halal-core/enforce.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import { generateReportChecksum, generateReportSignature } from "../src/halal-core/report/signReport.js";
import { verifyReportSignature } from "../src/halal-core/report/verifyReport.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import type { HalalCheckResult } from "../src/halal-core/status.js";

// A build that requires an authenticated report records that requirement inside the signed payload, so the
// artifact carries it and a start enforces it. Without that, the requirement lived only in the build's
// environment: an artifact built with authentication required served at start under
// RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT, which is an operator's decision about an artifact that never recorded a
// requirement, not a way to overrule a project that did.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const SECRET = "resux-recorded-requirement-secret-at-least-32-chars";
const FLAG = "RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT";

describe("the report records that its build required authentication", () => {
  let tempDir: string;
  let outDir: string;
  const originalEnv = { ...process.env };
  const reportPath = () => path.join(outDir, "halal-report.json");
  const logged = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => String(call[0])).join("\n");

  const reportBody = (overrides: Record<string, unknown> = {}) => ({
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

  // A report exactly as a build that required authentication writes it, and one written before the field existed.
  const writeReport = async (body: Record<string, unknown>) =>
    writeFile(reportPath(), JSON.stringify({ ...body, signature: generateReportSignature(body, SECRET) }), "utf8");

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-recorded-"));
    outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
    delete process.env[FLAG];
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

  it("writes the requirement into the signed report, and verifies with the build's secret", async () => {
    const written = generateHalalReport(scanProject(tempDir), { projectType: "website" }, outDir, {
      requireAuthenticated: true,
      recordAuthenticationRequirement: true,
      signingSecret: SECRET,
    });

    const onDisk = JSON.parse(await readFile(reportPath(), "utf8")) as HalalCheckResult;
    expect(onDisk.requireAuthenticated).toBe(true);
    expect(written.requireAuthenticated).toBe(true);
    // The field is inside the payload the signature covers, so it cannot be added or removed without breaking it.
    expect(verifyReportSignature(onDisk, { secret: SECRET, requireAuthenticated: true })).toBe(true);
    const { signature, ...payload } = onDisk;
    expect(verifyReportSignature({ ...payload, requireAuthenticated: false } as HalalCheckResult, { secret: SECRET })).toBe(false);
  }, 30000);

  it("records the requirement as false for a build that did not require authentication", async () => {
    generateHalalReport(scanProject(tempDir), { projectType: "website" }, outDir, {
      requireAuthenticated: false,
      recordAuthenticationRequirement: false,
    });

    const onDisk = JSON.parse(await readFile(reportPath(), "utf8")) as HalalCheckResult;
    // The current format records the requirement either way, so a missing field is an edited file rather than an
    // artifact that did not require authentication.
    expect(onDisk.reportFormat).toBe(2);
    expect(onDisk.requireAuthenticated).toBe(false);
  }, 30000);

  it("refuses a current-format report whose requirement field was stripped, whatever the flag says", async () => {
    // The reviewer's case: the field is removed from an HMAC report this process cannot check, and the operator's
    // escape hatch is set. The artifact declares the current format, so the missing field is the signal.
    await writeReport(reportBody({ reportFormat: 2 }));
    process.env[FLAG] = "true";

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("declares format 2");
    expect(errors).toContain("edited after the build");
    expect(logged(vi.mocked(console.warn))).not.toContain("cannot be verified");
  });

  it("refuses a report whose format is present but not a format this framework writes", async () => {
    // A quoted "2" would otherwise look like a report that never carried a format, and step around the check above.
    await writeReport(reportBody({ reportFormat: "2" }));
    process.env[FLAG] = "true";

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("declares a format this framework does not write");
    expect(errors).toContain('"2"');
  });

  it("refuses a report that declares format 1, which this framework does not write", async () => {
    await writeReport(reportBody({ reportFormat: 1 }));
    process.env[FLAG] = "true";

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("declares a format this framework does not write");
    expect(errors).toContain("1");
  });

  it("documents the residual: a rewritten report whose requirement was flipped to false still serves under the flag", async () => {
    // Nothing in this process can verify the file, so a rewrite that keeps the format and sets the field to false is
    // indistinguishable from a build that did not require authentication. This test records the residual rather than
    // pretending it is closed. It is confined to a process with no secret, and a production build now always carries
    // one, so the case is a preview or local context.
    await writeReport(reportBody({ reportFormat: 2, requireAuthenticated: false }));
    process.env[FLAG] = "true";

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(logged(vi.mocked(console.warn))).toContain("cannot be verified");
  });

  it("still refuses a stripped field when the flag is not set either", async () => {
    await writeReport(reportBody({ reportFormat: 2 }));

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("declares format 2");
  });

  it("refuses a report that records the requirement when start has no secret, even with the escape hatch set", async () => {
    await writeReport(reportBody({ requireAuthenticated: true }));
    process.env[FLAG] = "true"; // start is a new process with no secret, and the operator reached for the flag

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    const errors = logged(vi.mocked(console.error));
    expect(errors).toContain("the report records that its build required an authenticated report");
    expect(errors).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    // The flag's warning must not appear: nothing was excused.
    expect(logged(vi.mocked(console.warn))).not.toContain("cannot be verified");
  });

  it("serves a format-1 artifact that records nothing, as it did before the field existed", async () => {
    // No reportFormat and no requirement: a report written before either field existed. Older artifacts keep the
    // behaviour they had, which is the compatibility this change promises.
    await writeReport(reportBody());
    process.env[FLAG] = "true";

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(logged(vi.mocked(console.warn))).toContain("cannot be verified");
  });

  it("serves a report that records the requirement when start has the same secret", async () => {
    await writeReport(reportBody({ requireAuthenticated: true }));
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(() => enforceProductionServerGuard(outDir)).not.toThrow();
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it("still refuses a report edited after a build that required authentication", async () => {
    await writeReport(reportBody({ requireAuthenticated: true }));
    const edited = JSON.parse(await readFile(reportPath(), "utf8")) as Record<string, unknown>;
    edited.status = "allowed";
    edited.recommendedAction = "None, edited after the build";
    await writeFile(reportPath(), JSON.stringify({ ...edited, signature: generateReportChecksum(edited) }), "utf8");
    process.env[FLAG] = "true";

    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    expect(logged(vi.mocked(console.error))).toContain("plain sha256 checksum");
  });

  it("keeps the build guard's own check in step with the recorded requirement", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
    process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED = "true";
    await enforceBuildGuard(tempDir, outDir);

    const onDisk = JSON.parse(await readFile(reportPath(), "utf8")) as HalalCheckResult;
    expect(onDisk.requireAuthenticated).toBe(true);
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET; // start is a new process without it
    expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
  }, 30000);
});
