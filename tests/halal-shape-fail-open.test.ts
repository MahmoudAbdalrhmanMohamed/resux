import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { declaredBuildDirs, loadProjectPolicy, mirrorFoldedPolicyIntoBuiltOutput } from "../src/halal-core/config.js";

// Shape is not evidence. Each case here is a project that happens to look like a build output - a `server` directory, a
// `config.mjs` in it - without one. The scanner read those as deployments and got three things wrong: it took a source
// file for the project's policy, it skipped the directory as build output, and the build wrote its own config over the
// project's file. Only a directory something declares may be treated as a build output.

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "resux-shape-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function projectWithSourceServerDir(root: string): Promise<string> {
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "shape", private: true, type: "module" }));
  await writeFile(path.join(root, "resux.config.ts"), 'export default { halalAI: { runtimeScanMaxCharacters: 900 } };\n');
  await mkdir(path.join(root, "src", "server"), { recursive: true });
  await writeFile(
    path.join(root, "src", "server", "config.mjs"),
    'export default { halalAI: { provider: "openai", model: "gpt-4o-mini" }, halalScan: { enabled: true } };\n',
  );
  return root;
}

describe("a source directory that looks like a build output", () => {
  it("does not replace the project's policy with a module in src/server", async () => {
    const root = await projectWithSourceServerDir(await makeRoot());
    const moduleDir = path.join(root, "src", "server", "node_modules", "resuxjs", "dist", "halal-core");
    await mkdir(moduleDir, { recursive: true });

    const policy = await loadProjectPolicy(root, { moduleDir });

    // The project's own config decides. Reading src/server/config.mjs as a shipped config made halalAI undefined, which
    // is weaker scanning than the project configured.
    expect(policy.halalAI).toEqual({ runtimeScanMaxCharacters: 900 });
    expect(policy.halalAI).not.toHaveProperty("provider");
    expect(policy.halalAI).not.toHaveProperty("model");
    expect(declaredBuildDirs(root)).toEqual([".output", ".resux"]);
  });

  it("leaves the project's own file byte-identical when the build mirrors its config", async () => {
    const root = await projectWithSourceServerDir(await makeRoot());
    const source = path.join(root, "src", "server", "config.mjs");
    const before = await readFile(source);

    // The build output is `.output`; the project's `src/server/config.mjs` merely looks like one. The mirror writes only
    // into a directory the build produced, so the project's own file survives byte for byte. Recognising the source
    // directory by its shape wrote the framework's compiled policy over it.
    const outDir = path.join(root, ".build-out");
    await mkdir(path.join(outDir, "server"), { recursive: true });
    await writeFile(path.join(outDir, "server", "config.mjs"), 'export default { halalScan: { enabled: true } };\n');
    const beforeConfig = await readFile(source);
    await mkdir(path.join(root, ".output", "server"), { recursive: true });

    const written = mirrorFoldedPolicyIntoBuiltOutput(root, outDir);

    expect(await readFile(source)).toEqual(before);
    expect(await readFile(source)).toEqual(beforeConfig);
    // The compiled config reaches the other output the build produced, and the project's file is left alone.
    expect(written).toBe(path.join(root, ".output", "server", "config.mjs"));
  });

  it("mirrors into the configured build directory and never into src", async () => {
    const root = await makeRoot();
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "shape", private: true, type: "module" }));
    await writeFile(path.join(root, "resux.config.ts"), 'export default { buildDir: ".build-out" };\n');
    await mkdir(path.join(root, "src", "server"), { recursive: true });
    await writeFile(path.join(root, "src", "server", "config.mjs"), "// project module\n");
    const before = await readFile(path.join(root, "src", "server", "config.mjs"));

    const outDir = path.join(root, ".build-out");
    await mkdir(path.join(outDir, "server"), { recursive: true });
    await writeFile(path.join(outDir, "server", "index.mjs"), "// bundle\n");
    await writeFile(path.join(outDir, "server", "config.mjs"), 'export default { halalScan: { enabled: true } };\n');

    expect(declaredBuildDirs(root)).toEqual([".build-out", ".output", ".resux"]);
    mirrorFoldedPolicyIntoBuiltOutput(root, outDir);

    expect(await readFile(path.join(root, "src", "server", "config.mjs"))).toEqual(before);
    expect(existsSync(path.join(outDir, "server", "config.mjs"))).toBe(true);
  });
});
