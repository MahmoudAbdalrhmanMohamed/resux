import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard, enforcePreviewGuard } from "../src/halal-core/enforce.js";

// A build without RESUX_HALAL_REPORT_SIGNING_SECRET signs with a temporary secret, so a later start or preview
// cannot verify it. The messages must say how to fix that. Behaviour (the rejection) is unchanged.
describe("Halal report signing secret hints", () => {
  let tempDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-hint-"));
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("the build warning says start and preview will reject the build and how to fix it", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await enforceBuildGuard(tempDir, outDir);
    const text = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET is not configured");
    expect(text).toContain("will reject this build");
    expect(text).toContain(".env.example");
  });

  it("start and preview still reject, and the error names the missing secret and the way out", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await enforceBuildGuard(tempDir, outDir);
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET; // a later command is a new process without it
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("exit"); }) as never);
    expect(() => enforcePreviewGuard(outDir)).toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    const text = error.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("Preview rejected: Report integrity check is invalid");
    expect(text).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET is not set");
    expect(text).toContain("node .output/server/index.mjs");
  });

  it("adds no hint when a secret is set and the report is simply missing", () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "x".repeat(40);
    const outDir = path.join(tempDir, ".resux");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("exit"); }) as never);
    expect(() => enforcePreviewGuard(outDir)).toThrow("exit");
    const text = error.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("report file is missing");
    expect(text).not.toContain("is not set");
  });
});
