import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveDeployment } from "../src/deploy/index.js";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";

// A Halal report served in production has to be signed with a secret. Without one the artifact carries an unkeyed
// checksum, which anyone who can write to the deployed output can edit and recompute, so a build that targets a real
// deployment fails instead of warning.
//
// "Production" is a question about the environment, not about which module the resolution landed on: a provider that
// set its own variable, or a project that set deploy.target. A committed netlify.toml or wrangler.toml, and a
// NITRO_PRESET for a local node-server or static build, are configuration in a repository rather than a deployment,
// so they keep the warning and build.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const CONFIG_TARGET_VERCEL = `export default defineResuxConfig({
  deploy: {
    target: "vercel"
  }
});`;

const shapes: Array<{
  name: string;
  files: Record<string, string>;
  env: Record<string, string>;
  production: boolean;
}> = [
  { name: "a plain local build", files: {}, env: {}, production: false },
  {
    name: "a committed netlify.toml",
    files: { "netlify.toml": '[build]\n  command = "npm run build"\n  publish = ".output/public"\n' },
    env: {},
    production: false,
  },
  { name: "a committed wrangler.toml", files: { "wrangler.toml": 'name = "app"\n' }, env: {}, production: false },
  { name: "NITRO_PRESET=node-server", files: {}, env: { NITRO_PRESET: "node-server" }, production: false },
  { name: "NITRO_PRESET=static", files: {}, env: { NITRO_PRESET: "static" }, production: false },
  { name: "NITRO_PRESET=vercel", files: {}, env: { NITRO_PRESET: "vercel" }, production: true },
  { name: "NITRO_PRESET=netlify", files: {}, env: { NITRO_PRESET: "netlify" }, production: true },
  { name: "VERCEL=1", files: {}, env: { VERCEL: "1" }, production: true },
  { name: "CF_PAGES=1", files: {}, env: { CF_PAGES: "1" }, production: true },
  { name: "CLOUDFLARE_PAGES=1", files: {}, env: { CLOUDFLARE_PAGES: "1" }, production: true },
  { name: "WORKERS_CI=1", files: {}, env: { WORKERS_CI: "1" }, production: true },
  { name: "deploy.target=vercel in resux.config.ts", files: { "resux.config.ts": CONFIG_TARGET_VERCEL }, env: {}, production: true },
];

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

  const makeApp = async (files: Record<string, string>) => {
    const root = path.join(tempDir, `app-${Math.random().toString(36).slice(2)}`);
    await mkdir(root, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(root, name), content, "utf8");
    }
    return root;
  };

  const resolveOptions = async (files: Record<string, string>, env: Record<string, string>) => {
    const root = await makeApp(files);
    const outDir = path.join(root, ".resux");
    await mkdir(outDir, { recursive: true });
    const deployment = await resolveDeployment(root, outDir, env);
    return {
      root,
      outDir,
      options: {
        deployTarget: deployment.target,
        deployReason: deployment.reason,
        deployTargetIsProduction: deployment.isProductionDeployment,
      },
    };
  };

  for (const shape of shapes) {
    it(`resolves ${shape.name} as ${shape.production ? "a deployment" : "local"}`, async () => {
      const { outDir, options } = await resolveOptions(shape.files, shape.env);

      expect(options.deployTargetIsProduction).toBe(shape.production);
      // The flag does not read the human-readable reason: a resolution that names a provider but is not deploying,
      // and one that names the default target but is, are both representable.
      expect(typeof options.deployReason).toBe("string");
      expect(outDir.endsWith(".resux")).toBe(true);
    }, 30000);
  }

  it("fails a provider build with no secret, naming the secret, the target and the detection", async () => {
    const { root, outDir, options } = await resolveOptions({}, { VERCEL: "1" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);

    await expect(enforceBuildGuard(root, outDir, options)).rejects.toThrow("exit");

    const text = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(text).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(text).toContain("vercel");
    expect(text).toContain("environment provider");
  }, 30000);

  it("fails a deploy.target build with no secret", async () => {
    const { root, outDir, options } = await resolveOptions({ "resux.config.ts": CONFIG_TARGET_VERCEL }, {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);

    await expect(enforceBuildGuard(root, outDir, options)).rejects.toThrow("exit");
    expect(error.mock.calls.map((call) => String(call[0])).join("\n")).toContain("resux.config deploy.target");
  }, 30000);

  it("still warns, and builds, for a project with a committed netlify.toml", async () => {
    const files = { "netlify.toml": '[build]\n  command = "npm run build"\n' };
    const { root, outDir, options } = await resolveOptions(files, {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);

    await enforceBuildGuard(root, outDir, options);

    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toContain("unauthenticated checksum");
  }, 30000);

  it("still warns, and builds, for NITRO_PRESET=node-server", async () => {
    const { root, outDir, options } = await resolveOptions({}, { NITRO_PRESET: "node-server" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);

    await enforceBuildGuard(root, outDir, options);

    expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toContain("unauthenticated checksum");
  }, 30000);

  it("builds a deployment when the secret is configured", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "s".repeat(40);
    const { root, outDir, options } = await resolveOptions({}, { VERCEL: "1" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);

    await enforceBuildGuard(root, outDir, options);

    expect(error).not.toHaveBeenCalled();
  }, 30000);
});
