import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadProjectPolicy, validatePolicyConfig } from "../src/halal-core/config.js";

// A deployment resolves its halal policy from the compiled config its build shipped. The module is installed under the
// deployment's own `node_modules`, so it is not inside the build output, and the output is one directory above it. The
// lookup used to start from `process.cwd()` instead, so a server started anywhere but the project root read no config
// at all and scanned on the framework defaults: every key the project set was ignored, and a response over the default
// 500,000-character ceiling was refused with a message about haram content.
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** The bytes a build leaves in a Nitro output: the config module's source, as a raw chunk. */
async function writeShippedConfig(serverDir: string, config: Record<string, unknown>): Promise<void> {
  const rawDir = path.join(serverDir, "chunks", "raw");
  await mkdir(rawDir, { recursive: true });
  const source = `export default ${JSON.stringify(config)};`;
  await writeFile(path.join(rawDir, "config.mjs"), `const config = ${JSON.stringify(source)};`, "utf8");
}

async function deployment(config: Record<string, unknown>): Promise<{ appRoot: string; moduleDir: string }> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-policy-"));
  roots.push(appRoot);
  await writeShippedConfig(path.join(appRoot, ".output", "server"), config);
  await writeFile(path.join(appRoot, ".output", "server", "index.mjs"), "// server bundle\n", "utf8");
  // Where a deployment's node_modules puts the framework.
  const moduleDir = path.join(appRoot, "node_modules", "resuxjs", "dist");
  await mkdir(moduleDir, { recursive: true });
  return { appRoot, moduleDir };
}

describe("a deployment's policy is found from the module, not from the working directory", () => {
  it("reads the shipped config when the process starts in the project root", async () => {
    const { appRoot, moduleDir } = await deployment({ halalAI: { runtimeScanMaxCharacters: 2_000_000 } });
    const policy = await loadProjectPolicy(appRoot, { moduleDir });
    expect(policy.halalAI?.runtimeScanMaxCharacters).toBe(2_000_000);
  });

  it("reads the same config when the process starts inside the build output", async () => {
    const { appRoot, moduleDir } = await deployment({ halalAI: { runtimeScanMaxCharacters: 2_000_000 } });
    // A host that sets its working directory to the output, or to any other directory, still gets this deployment's
    // policy: the config is found above the module, not under the current directory.
    const policy = await loadProjectPolicy(path.join(appRoot, ".output"), { moduleDir });
    expect(policy.halalAI?.runtimeScanMaxCharacters).toBe(2_000_000);
  });

  it("keeps the project's own config when a stale build output sits in the root", async () => {
    const { appRoot, moduleDir } = await deployment({ halalAI: { runtimeScanMaxCharacters: 9_000_000 } });
    await writeFile(
      path.join(appRoot, "resux.config.ts"),
      "export default { halalAI: { runtimeScanMaxCharacters: 700000 } };\n",
      "utf8",
    );
    // Running from source: the file the developer is editing outranks a `.output` left over from an earlier build.
    const policy = await loadProjectPolicy(appRoot, { moduleDir });
    expect(policy.halalAI?.runtimeScanMaxCharacters).toBe(700_000);
  });

  it("runs on the defaults when the app has no config and the output has no compiled copy", async () => {
    // A project with no resux.config.ts never gets a config.mjs written, so an app root with an in-progress or finished
    // build output and no readable config is a project that has no policy, not a broken deployment. Treating it as
    // unreadable refused every build of an app that relies on the defaults.
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-bare-app-"));
    roots.push(appRoot);
    await mkdir(path.join(appRoot, ".resux", "server"), { recursive: true });
    const moduleDir = path.join(appRoot, "node_modules", "resuxjs", "dist");
    await mkdir(moduleDir, { recursive: true });

    const policy = await loadProjectPolicy(appRoot, { moduleDir });
    expect(policy).toEqual({});
  });

  it("refuses a finished output whose config is there but unreadable", async () => {
    // The fail-closed half: a deployment whose compiled config is present and cannot be read must refuse, not run on
    // framework defaults. That is the state the whole policy-lookup fix exists to make impossible.
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-corrupt-"));
    roots.push(appRoot);
    const serverDir = path.join(appRoot, ".resux", "server");
    await mkdir(serverDir, { recursive: true });
    await writeFile(path.join(serverDir, "config.mjs"), "this is not a config module\n", "utf8");
    const moduleDir = path.join(appRoot, "node_modules", "resuxjs", "dist");
    await mkdir(moduleDir, { recursive: true });

    await expect(loadProjectPolicy(appRoot, { moduleDir })).rejects.toThrow(/could not be read from the config this build shipped/);
  });

  it("refuses when the module is inside a build output whose config cannot be read", async () => {
    // The genuine deployment case: the framework is bundled into the output, so the shipped copy is the only copy of the
    // policy. There, a missing or unreadable config is a broken artifact and refusing is right.
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-broken-"));
    roots.push(appRoot);
    await mkdir(path.join(appRoot, ".output", "server", "chunks", "raw"), { recursive: true });
    const moduleDir = path.join(appRoot, ".output", "server", "chunks");
    await mkdir(moduleDir, { recursive: true });

    await expect(loadProjectPolicy(appRoot, { moduleDir })).rejects.toThrow(/could not be read from the config this build shipped/);
  });
});

describe("the runtime scan cannot be switched off", () => {
  it("rejects halalAI.runtimeScan: false and says what would be lost", () => {
    expect(() => validatePolicyConfig({ halalAI: { runtimeScan: false } })).toThrow(
      /"halalAI\.runtimeScan" cannot be set to false/,
    );
    // The ceiling is the supported way to serve a large body, so the message has to name it.
    expect(() => validatePolicyConfig({ halalAI: { runtimeScan: false } })).toThrow(/runtimeScanMaxCharacters/);
  });

  it("still accepts the keys that make the scan stricter or larger", () => {
    expect(() => validatePolicyConfig({ halalAI: { runtimeScan: true, runtimeScanMaxCharacters: 900_000 } })).not.toThrow();
  });
});
