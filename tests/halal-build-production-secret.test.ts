import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard } from "../src/halal-core/enforce.js";

// A Halal report served in production has to be signed with a secret. Without one the artifact carries an unkeyed
// checksum, which anyone who can write to the deployed output can edit and recompute, so a build that targets a real
// deployment fails instead of warning. A local build keeps the warning: the local default target is not production.

describe("a build for a deployment requires the report signing secret", () => {
  let tempDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-prod-secret-"));
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("fails the build and names the secret when the deploy target is a real deployment", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);

    await expect(
      enforceBuildGuard(tempDir, outDir, {
        deployTarget: "vercel",
        deployReason: "environment provider (vercel)",
        deployTargetIsProduction: true,
      }),
    ).rejects.toThrow("exit");

    expect(exit).toHaveBeenCalledWith(1);
    const text = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(text).toContain("vercel");
    expect(text).toContain("environment provider (vercel)");
  }, 30000);

  it("still warns, and builds, for the local default target", async () => {
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);

    await enforceBuildGuard(tempDir, outDir, {
      deployTarget: "node",
      deployReason: "default node target",
      deployTargetIsProduction: false,
    });

    expect(exit).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    const text = warn.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("unauthenticated checksum");
  }, 30000);

  it("builds a deployment when the secret is configured", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "s".repeat(40);
    const outDir = path.join(tempDir, ".resux");
    await mkdir(outDir, { recursive: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);

    await enforceBuildGuard(tempDir, outDir, {
      deployTarget: "vercel",
      deployReason: "environment provider (vercel)",
      deployTargetIsProduction: true,
    });

    expect(exit).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  }, 30000);
});
