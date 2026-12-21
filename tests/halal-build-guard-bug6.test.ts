import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";
import { checkOnDiskReportSignature } from "../src/halal-core/tamper/verifyReportSignature.js";

describe("Bug 6: Halal report signing secret in local builds", () => {
  let tempDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-bug6-"));
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("signs with an unauthenticated checksum and logs a warning when the signing secret is unset", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await enforceBuildGuard(tempDir, outDir);

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("RESUX_HALAL_REPORT_SIGNING_SECRET is not configured")
    );

    // The report has to be verifiable by a process that has no secret: a checksum, never a throwaway HMAC
    // whose secret dies with the build. That HMAC is what made `resux start` refuse a correctly deployed site.
    expect(process.env.RESUX_HALAL_REPORT_SIGNING_SECRET).toBeUndefined();
    const check = checkOnDiskReportSignature(outDir);
    expect(check.valid).toBe(true);
    expect(checkOnDiskReportSignature(outDir, { requireAuthenticated: true }).valid).toBe(false);

    const reportContent = JSON.parse(await readFile(path.join(outDir, "halal-report.json"), "utf8"));
    expect(reportContent.signature).toMatch(/^sha256:[a-f0-9]{64}$/);

    warnSpy.mockRestore();
  });

  it("signs the report with a configured signing secret so the production server guard accepts it", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });

    const fixtureSecret = "resux-deploy-verification-secret-not-for-production-use";
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = fixtureSecret;

    await enforceBuildGuard(tempDir, outDir);

    // The production server guard requires an authenticated signature
    // whenever a signing secret is configured; the build must satisfy it.
    const check = checkOnDiskReportSignature(outDir, {
      secret: fixtureSecret,
      requireAuthenticated: true
    });
    expect(check.valid).toBe(true);
  });

  it("requires signing secret with helpful error when requireAuthenticated is explicitly enabled", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });

    // Create policy with requireAuthenticated = true
    await writeFile(
      path.join(tempDir, "resux.halal.config.ts"),
      `export default { halalAI: { requireAuthenticated: true } };`,
      "utf8"
    );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null | undefined) => {
      throw new Error(`process.exit(${code})`);
    });

    await expect(
      enforceBuildGuard(tempDir, outDir)
    ).rejects.toThrow("process.exit(1)");

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("RESUX_HALAL_REPORT_SIGNING_SECRET must be configured with at least 32 characters when Halal report authentication is enabled")
    );

    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });
});
