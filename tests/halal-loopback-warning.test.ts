import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforcePreviewGuard } from "../src/halal-core/enforce.js";
import { generateReportChecksum } from "../src/halal-core/report/signReport.js";
import { bindsToLoopbackOnly } from "../src/cli.js";

// A start bound to a loopback address serves this machine and nothing else, so the guard stops repeating the
// build's "not authenticated" line there: the build already said it, and nobody off this machine can fetch the
// artifact. The direction that matters is the other one. The default bind is every interface, so a start that
// reaches other machines must keep saying its report is unauthenticated - and nothing tested either direction,
// which means a predicate that answered "loopback" for an absent --host would remove a security warning with
// every test still green. These cases pin the predicate and both directions of the guard.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const originalEnv = { ...process.env };

describe("bindsToLoopbackOnly", () => {
  it("is false when no host was given, because that binds every interface", () => {
    expect(bindsToLoopbackOnly(undefined)).toBe(false);
    expect(bindsToLoopbackOnly("")).toBe(false);
    expect(bindsToLoopbackOnly("   ")).toBe(false);
  });

  it("is false for the wildcard addresses a host or container uses", () => {
    expect(bindsToLoopbackOnly("0.0.0.0")).toBe(false);
    expect(bindsToLoopbackOnly("::")).toBe(false);
  });

  it("is true for the names and addresses that mean this machine only", () => {
    expect(bindsToLoopbackOnly("localhost")).toBe(true);
    expect(bindsToLoopbackOnly("LOCALHOST")).toBe(true);
    expect(bindsToLoopbackOnly("127.0.0.1")).toBe(true);
    expect(bindsToLoopbackOnly("::1")).toBe(true);
    expect(bindsToLoopbackOnly("[::1]")).toBe(true);
  });

  it("is false for anything else, including a loopback address it does not list", () => {
    expect(bindsToLoopbackOnly("example.com")).toBe(false);
    expect(bindsToLoopbackOnly("127.0.0.2")).toBe(false);
    expect(bindsToLoopbackOnly("10.0.0.5")).toBe(false);
  });
});

describe("the start guard repeats the unauthenticated warning only where the artifact can be reached", () => {
  let tempDir: string;
  let outDir: string;

  const reportPath = () => path.join(outDir, "halal-report.json");
  const logged = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => String(call[0])).join("\n");

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-loopback-"));
    outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
    delete process.env.RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT;
    // A build made without a secret: a checksum any process can verify, so the guard serves it and warns.
    const report = {
      status: "allowed",
      riskLevel: "low",
      categories: [],
      confidence: 1,
      reasons: [],
      matchedFiles: [],
      matchedSnippets: [],
      recommendedAction: "None",
      createdDate: new Date().toISOString(),
    };
    await writeFile(reportPath(), JSON.stringify({ ...report, signature: generateReportChecksum(report) }), "utf8");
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

  it("warns on the default bind, where every interface is served", () => {
    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(logged(vi.mocked(console.warn))).toContain("unauthenticated checksum");
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });

  it("warns when the caller says explicitly that this is not a loopback bind", () => {
    expect(() => enforcePreviewGuard(outDir, { localOnly: false })).not.toThrow();
    expect(logged(vi.mocked(console.warn))).toContain("unauthenticated checksum");
  });

  it("says nothing about authentication when the server is loopback only", () => {
    expect(() => enforcePreviewGuard(outDir, { localOnly: true })).not.toThrow();
    expect(logged(vi.mocked(console.warn))).not.toContain("unauthenticated checksum");
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });
});
