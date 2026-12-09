import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard, enforcePreviewGuard } from "../src/halal-core/enforce.js";

// A build without RESUX_HALAL_REPORT_SIGNING_SECRET used to sign the report with a temporary HMAC secret and
// then have `resux start` refuse that build at cold start, so a deployed site returned 500 on every route while
// the programmatic handler served the same artifact. Now such a build writes an unauthenticated checksum that
// any process can verify, start serves it and says so, and a modified report is still rejected everywhere.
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

  it("the build warning names the unauthenticated checksum and the variable that authenticates it", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await enforceBuildGuard(tempDir, outDir);
    const text = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET is not configured");
    expect(text).toContain("unauthenticated checksum");
    expect(text).toContain("still reject a modified report");
    expect(text).toContain(".env.example");
    expect(text).not.toContain("will reject this build");
  });

  it("start serves the build and warns, instead of rejecting it at cold start", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await enforceBuildGuard(tempDir, outDir);
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET; // a later command is a new process without it
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(exit).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    const text = vi.mocked(console.warn).mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("unauthenticated checksum");
    expect(text).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
  });

  it("still rejects a missing report when a secret is set, and does not call it unauthenticated", () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "x".repeat(40);
    const outDir = path.join(tempDir, ".resux");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);
    expect(() => enforcePreviewGuard(outDir)).toThrow("exit");
    const text = error.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("report file is missing");
    expect(text).not.toContain("unauthenticated");
  });
});
