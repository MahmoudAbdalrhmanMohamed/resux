import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { enforceBuildGuard, enforceDevGuard } from "../src/halal-core/build-guards.js";
import { enforceDeploymentGuard, enforcePreviewGuard, enforceProductionServerGuard } from "../src/halal-core/enforce.js";

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

describe("Halal guards cannot be skipped through environment variables", () => {
  let dir: string;
  let outDir: string;
  const saved = { ...process.env };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "resux-halal-envbypass-"));
    outDir = path.join(dir, ".resux");
    await mkdir(outDir, { recursive: true });
    await mkdir(path.join(dir, "pages"), { recursive: true });
    await writeFile(
      path.join(dir, "pages", "index.vue"),
      "<template><main><h1>Online casino and betting, play roulette and win jackpot</h1></main></template>\n",
    );
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code?: unknown) => {
      throw new ExitCalled(code);
    }) as never);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.env = { ...saved };
    await rm(dir, { recursive: true, force: true });
  });

  for (const [name, value] of [["NODE_ENV", "test"], ["VITEST", "1"]] as const) {
    it(`build guard still blocks a blocked project when ${name}=${value}`, async () => {
      process.env[name] = value;
      await expect(enforceBuildGuard(dir, outDir)).rejects.toBeInstanceOf(ExitCalled);
    });

    it(`dev guard still blocks a blocked project when ${name}=${value}`, async () => {
      process.env[name] = value;
      await expect(enforceDevGuard(dir, outDir)).rejects.toBeInstanceOf(ExitCalled);
    });

    it(`deployment guard still rejects a missing report when ${name}=${value}`, () => {
      process.env[name] = value;
      expect(() => enforceDeploymentGuard(outDir)).toThrow(ExitCalled);
    });

    it(`preview guard still rejects a missing report when ${name}=${value}`, () => {
      process.env[name] = value;
      expect(() => enforcePreviewGuard(outDir)).toThrow(ExitCalled);
    });

    it(`production server guard still rejects a bad signature when ${name}=${value} and a secret is set`, () => {
      process.env[name] = value;
      process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "x".repeat(40);
      expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
    });
  }
});
