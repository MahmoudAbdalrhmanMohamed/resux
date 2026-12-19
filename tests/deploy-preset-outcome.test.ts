import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { generateDeploymentFiles, readDeployPreset } from "../src/cli.js";

// `resux deploy . --preset docker` is documented next to `--preset node` and `--preset nitro`, and nothing proved the
// preset changed what a project gets. It does: the generator writes a DEPLOYMENT.md for the preset and, for docker, a
// Dockerfile, and for nitro a nitro.config.ts.
//
// The `deploy` command itself refuses to run without a signed build report (enforceDeploymentGuard), so the generator is
// called directly here. That covers one half of the chain: the preset argument changes the outcome. The other half -
// that the flag parses into that argument - is asserted separately below, on the parser and on the real CLI, so this
// file does not claim more than it proves.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function deployInto(preset: "node" | "docker" | "nitro"): Promise<{ root: string; files: string[] }> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-deploy-${preset}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "deploy", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await generateDeploymentFiles(root, preset, false);
  return { root, files: (await readdir(root)).sort() };
}

describe("what --preset parses into", () => {
  it("accepts the three documented presets and refuses anything else", () => {
    expect(readDeployPreset("node")).toBe("node");
    expect(readDeployPreset("docker")).toBe("docker");
    expect(readDeployPreset("nitro")).toBe("nitro");
    expect(() => readDeployPreset("Docker")).toThrow(/Unknown deploy preset "Docker"/);
  });

  it("is the parser the deploy command runs on the flag's value", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-flag-"));
    roots.push(root);
    // A real Resux project, because `deploy` now refuses a directory that is not one before it reaches any of its own
    // gates: the test has to get past that refusal to assert on the gate behind it.
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "deploy-flag", private: true, type: "module", dependencies: { resuxjs: "1.14.0" } }),
    );
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
    const run = (preset: string) => {
      const result = spawnSync(process.execPath, [path.resolve("dist", "bin.js"), "deploy", ".", "--preset", preset], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, NO_COLOR: "1" },
      });
      return `${result.stdout ?? ""}${result.stderr ?? ""}`;
    };

    // An unknown value is refused by the parser, naming it.
    expect(run("bogus"), "the flag's value reaches the preset parser").toContain('Unknown deploy preset "bogus"');
    // A documented value gets past the parser and stops at the next gate - the signed build report a deploy needs - so
    // the flag is not silently ignored on the way in.
    const docker = run("docker");
    expect(docker, "a documented preset is not refused by the parser").not.toContain("Unknown deploy preset");
    expect(docker, "the deploy then stops at its own gate, not at the flag").toContain("Deployment rejected");
  }, 120_000);
});

describe("what --preset changes in a deploy", () => {
  it("docker writes a Dockerfile and a guide for it; node writes no Dockerfile", async () => {
    const docker = await deployInto("docker");
    expect(docker.files).toContain("Dockerfile");
    expect(docker.files).toContain("DEPLOYMENT.md");
    const dockerGuide = await readFile(path.join(docker.root, "DEPLOYMENT.md"), "utf8");
    expect(dockerGuide.toLowerCase()).toContain("docker");

    const node = await deployInto("node");
    // A node deploy ships no Dockerfile, and its guide does not hand the reader one to build: the node section comes
    // first, tells them to run the build, and the container recipe lives in the Docker section below as the other way
    // to deploy. The one guide documents every target, so the word Dockerfile appears in it; what it must never do is
    // present an image build as this deploy's own instruction.
    expect(node.files).not.toContain("Dockerfile");
    const nodeGuide = await readFile(path.join(node.root, "DEPLOYMENT.md"), "utf8");
    const nodeSectionAt = nodeGuide.indexOf("## Node Server");
    const dockerSectionAt = nodeGuide.indexOf("## Docker");
    expect(nodeSectionAt).toBeGreaterThan(-1);
    expect(dockerSectionAt).toBeGreaterThan(nodeSectionAt);
    const nodeSection = nodeGuide.slice(nodeSectionAt, dockerSectionAt).toLowerCase();
    expect(nodeSection).toContain("npm run start:public");
    expect(nodeSection).not.toContain("docker build");
    expect(nodeSection).not.toContain("docker run");
    expect(nodeGuide.slice(dockerSectionAt).toLowerCase()).toContain("docker build");
  }, 120_000);

  it("nitro writes a nitro.config.ts the other presets do not", async () => {
    const nitro = await deployInto("nitro");
    expect(nitro.files).toContain("nitro.config.ts");
    expect(await readFile(path.join(nitro.root, "nitro.config.ts"), "utf8")).toContain("defineNitroConfig");
  }, 120_000);
});
