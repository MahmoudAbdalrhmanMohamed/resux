import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";
import { enforcePreviewGuard } from "../src/halal-core/enforce.js";
import { createIntegritySignature } from "../src/halal-core/crypto/integrity.js";

// A build without RESUX_HALAL_REPORT_SIGNING_SECRET used to sign the report with a temporary HMAC secret and
// then have `resux start` refuse that build at cold start, so a deployed site returned 500 on every route while
// the programmatic handler served the same artifact. Now such a build writes an unauthenticated checksum that
// any process can verify, and start serves it and says so. That checksum is unkeyed, so it catches an edit that does
// not recompute it and nothing more: the warning has to say that rather than promise a modified report is rejected.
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
    // The checksum is unkeyed, so an edited report whose checksum is recomputed verifies. The warning must not
    // promise a rejection it cannot deliver; it has to name what the checksum does catch.
    expect(text).not.toContain("still reject a modified report");
    expect(text).not.toMatch(/reject a modified report/i);
    expect(text).toContain("recompute");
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

describe("an unauthenticated checksum does not survive a deliberate edit", () => {
  let tempDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-rechecksum-"));
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("serves a report edited and re-checksummed, which is why the warning cannot claim rejection", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await enforceBuildGuard(tempDir, outDir);

    // Rewrite the verdict the way an editor would, then recompute the unauthenticated checksum over the result.
    const reportPath = path.join(outDir, "halal-report.json");
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as Record<string, unknown>;
    const { signature: _signature, ...rest } = report;
    const edited = { ...rest, status: "allowed", reasons: [] };
    const resigned = {
      ...edited,
      signature: createIntegritySignature(edited, { envName: "RESUX_HALAL_REPORT_SIGNING_SECRET" }),
    };
    writeFileSync(reportPath, JSON.stringify(resigned, null, 2));

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);

    expect(() => enforcePreviewGuard(outDir)).not.toThrow();
    expect(error).not.toHaveBeenCalled();
  }, 30000);
});
