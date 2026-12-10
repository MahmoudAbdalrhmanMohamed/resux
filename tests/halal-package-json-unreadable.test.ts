import { describe, expect, it, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanDependencies } from "../src/halal-core/scanner/scanDependencies.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";

// The dependency list feeds the prohibited-package rules. A manifest that could not be read or parsed used to be caught
// and turned into an empty dependency list, so a project whose package.json was broken passed the dependency check as
// if it had no dependencies at all. A manifest Halal Core cannot see now stops the scan and names the file.
const roots: string[] = [];

async function project(packageJson?: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-manifest-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  if (packageJson !== undefined) {
    await writeFile(path.join(root, "package.json"), packageJson);
  }
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a package.json the scanner cannot use", () => {
  it("fails the scan naming the file when the manifest is not valid JSON", async () => {
    const root = await project('{ "dependencies": { "left-pad": "^1.0.0" ,, }');

    expect(() => scanDependencies(root)).toThrow(/Cannot scan .*package\.json: the manifest is not valid JSON/);
    expect(() => scanProject(root)).toThrow(/Cannot scan .*package\.json: the manifest is not valid JSON/);
  }, 30_000);

  it("fails the scan naming the file when the manifest cannot be read", async () => {
    const root = await project();
    // A directory where the manifest belongs: reading it fails with EISDIR on every platform, no permissions needed.
    await mkdir(path.join(root, "package.json"));

    expect(() => scanDependencies(root)).toThrow(/Cannot scan .*package\.json: the manifest could not be read/);
  }, 30_000);

  it("fails the scan naming the file when the manifest is not a JSON object", async () => {
    const root = await project('"just a string"');

    expect(() => scanDependencies(root)).toThrow(/Cannot scan .*package\.json: the manifest does not hold a JSON object/);
  }, 30_000);

  it("still reads a valid manifest, and a project with no manifest has no dependencies", async () => {
    const valid = await project('{ "dependencies": { "left-pad": "^1.0.0" }, "devDependencies": { "vitest": "^1.0.0" } }');
    expect(scanDependencies(valid)).toEqual({ "left-pad": "^1.0.0", vitest: "^1.0.0" });

    const none = await project();
    expect(scanDependencies(none)).toEqual({});
  }, 30_000);
});
