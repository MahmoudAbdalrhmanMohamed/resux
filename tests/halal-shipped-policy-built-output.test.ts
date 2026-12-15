import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadProjectPolicy, mirrorFoldedPolicyIntoBuiltOutput, recordBuildPolicyProvenance } from "../src/halal-core/config.js";

// A build folds the policy from resux.halal.config.ts into its own compiled config, but Nitro bundles its own copy of
// the project's config module into .output/server/chunks/raw/config.mjs, made from the project's file and therefore
// without the folded policy. A server started from .output read that copy, so a documented setting did nothing in a
// built app: a project that set halalAI.runtimeScanMaxCharacters 2000000 still refused bodies at the 500,000 default.
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

const FOLDED = 'export default {"buildDir":".resux","halalAI":{"runtimeScanMaxCharacters":2000000}};\n';
const NITRO_COPY = 'export default {"buildDir":".resux"};\n';

async function builtApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-policy-"));
  roots.push(root);
  await mkdir(path.join(root, ".resux", "server"), { recursive: true });
  await writeFile(path.join(root, ".resux", "server", "config.mjs"), FOLDED, "utf8");
  await mkdir(path.join(root, ".output", "server", "chunks", "raw"), { recursive: true });
  await writeFile(path.join(root, ".output", "server", "chunks", "raw", "config.mjs"), NITRO_COPY, "utf8");
  await writeFile(path.join(root, ".output", "server", "index.mjs"), "// bundle\n", "utf8");
  return root;
}

describe("the policy a build folded in reaches the Nitro output", () => {
  it("writes the compiled config beside the Nitro output", async () => {
    const root = await builtApp();
    const written = mirrorFoldedPolicyIntoBuiltOutput(root, path.join(root, ".resux"));

    expect(written).toBe(path.join(root, ".output", "server", "config.mjs"));
    expect(await readFile(path.join(root, ".output", "server", "config.mjs"), "utf8")).toBe(FOLDED);
  });

  it("is what a deployment reads, instead of Nitro's copy without the policy", async () => {
    const root = await builtApp();
    const moduleDir = path.join(root, ".output", "server");
    // Before the mirror, the deployment reads Nitro's copy, which has no halalAI: that is the defect.
    const before = await loadProjectPolicy(root, { moduleDir });
    expect(before.halalAI).toBeUndefined();

    mirrorFoldedPolicyIntoBuiltOutput(root, path.join(root, ".resux"));
    const after = await loadProjectPolicy(root, { moduleDir });
    expect(after.halalAI).toEqual({ runtimeScanMaxCharacters: 2000000 });
  });

  it("reads the policy from a custom build directory the build recorded", async () => {
    // `.build-out/server` is neither `.output` nor `.resux`, and a deployment that ships its output has no config to
    // name it. The build's own provenance record is what identifies the directory; by name alone this resolved to the
    // defaults, and by shape alone a project directory could supply the policy.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-policy-custom-"));
    roots.push(root);
    await mkdir(path.join(root, ".build-out", "server"), { recursive: true });
    await writeFile(path.join(root, ".build-out", "server", "config.mjs"), FOLDED, "utf8");
    await writeFile(path.join(root, ".build-out", "server", "index.mjs"), "// bundle\n", "utf8");
    recordBuildPolicyProvenance(root, path.join(root, ".build-out", "server"));
    const moduleDir = path.join(root, ".build-out", "server", "node_modules", "resuxjs", "dist", "halal-core");

    const policy = await loadProjectPolicy(root, { moduleDir });
    expect(policy.halalAI).toEqual({ runtimeScanMaxCharacters: 2000000 });
  });

  it("refuses a custom build directory no build recorded, and names it", async () => {
    // Same tree, no marker: nothing says a build wrote this directory, and there is no project config to say what the
    // policy is. Reading it would enforce whatever it happens to hold, so it refuses and says where to look.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-policy-unmarked-"));
    roots.push(root);
    await mkdir(path.join(root, ".build-out", "server"), { recursive: true });
    await writeFile(path.join(root, ".build-out", "server", "config.mjs"), FOLDED, "utf8");
    await writeFile(path.join(root, ".build-out", "server", "index.mjs"), "// bundle\n", "utf8");
    const moduleDir = path.join(root, ".build-out", "server", "node_modules", "resuxjs", "dist", "halal-core");

    await expect(loadProjectPolicy(root, { moduleDir })).rejects.toThrow(/carries no record of a build writing it/);
    await expect(loadProjectPolicy(root, { moduleDir })).rejects.toThrow(path.join(".build-out", "server"));
  });

  it("writes nothing when there is no build output to write into", async () => {
    const root = await builtApp();
    await rm(path.join(root, ".output"), { recursive: true, force: true });
    await rm(path.join(root, ".resux"), { recursive: true, force: true });

    expect(mirrorFoldedPolicyIntoBuiltOutput(root, path.join(root, ".resux"))).toBeNull();
  });

  it("fails the build rather than shipping two policies that disagree", async () => {
    const root = await builtApp();
    // A directory where the file has to go: the write cannot land, and a build that shipped anyway would leave a
    // deployment enforcing Nitro's copy while the project's own config says something else.
    await mkdir(path.join(root, ".output", "server", "config.mjs"), { recursive: true });

    expect(() => mirrorFoldedPolicyIntoBuiltOutput(root, path.join(root, ".resux"))).toThrow(
      /could not write the compiled policy into the build output/,
    );
  });
});
