import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadProjectPolicy, recordBuildPolicyProvenance } from "../src/halal-core/config.js";

// A project directory can wear a build output's shape: a `server` directory with an `index.mjs` and a `config.mjs`. The
// scanner used to read the first such directory above the framework module as the deployment's policy, so a tree like
// `<root>/apps/server` supplied a weaker policy than the project configured, silently, and the project's halal file was
// never read. A directory is now a build output only when the build recorded that it wrote it, and a project's own
// config outranks anything that is merely shaped like one.

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "resux-provenance-"));
  roots.push(root);
  return root;
}

async function write(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, "utf8");
}

// The build writes its compiled config as a JSON object body, which is the shape the scanner reads.
const LAXER = 'export default { "halalAI": { "categories": { "music": "allow" } } };\n';
const HARDER = 'export default { "halalAI": { "categories": { "music": "block" } } };\n';

/** An app whose own directory is named `server`, with a module installed under it and a config.mjs nothing built. */
async function shapedApp(name: string): Promise<string> {
  const root = await makeRoot();
  const appRoot = path.join(root, "apps", "server");
  await write(path.join(appRoot, "package.json"), JSON.stringify({ name, private: true, type: "module" }));
  await write(path.join(appRoot, "index.mjs"), "export {};\n");
  await write(path.join(appRoot, "config.mjs"), LAXER);
  await mkdir(path.join(appRoot, "node_modules", "resuxjs", "dist", "halal-core"), { recursive: true });
  return appRoot;
}

function moduleDirOf(appRoot: string): string {
  return path.join(appRoot, "node_modules", "resuxjs", "dist", "halal-core");
}

describe("a directory shaped like a build output that no build wrote", () => {
  it("does not supply the policy over the project's halal file", async () => {
    const appRoot = await shapedApp("shaped-halal");
    await write(
      path.join(appRoot, "resux.halal.config.ts"),
      'export default { halalAI: { categories: { music: "block" } } };\n',
    );

    const policy = await loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) });

    // The halal file is the project's policy. The config.mjs beside the module used to win, and it says allow.
    expect(policy.halalAI?.categories).toEqual({ music: "block" });
  });

  it("does not supply the policy over a real resux.config.mjs", async () => {
    const appRoot = await shapedApp("shaped-config");
    await write(path.join(appRoot, "resux.config.mjs"), 'export default { halalAI: { categories: { music: "block" } } };\n');

    const policy = await loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) });

    expect(policy.halalAI?.categories).toEqual({ music: "block" });
  });

  it("is refused, and named, when the project has no config at all", async () => {
    const appRoot = await shapedApp("shaped-nothing");

    await expect(loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) })).rejects.toThrow(
      /shaped like a build output but carries no record of a build writing it/,
    );
    await expect(loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) })).rejects.toThrow(
      path.join("apps", "server"),
    );
  });

  it("stops counting once the build's own config is changed after the build", async () => {
    const appRoot = await shapedApp("shaped-edited");
    await write(
      path.join(appRoot, "resux.halal.config.ts"),
      'export default { halalAI: { categories: { music: "block" } } };\n',
    );
    // A marker over the file, then the file changed: the marker no longer describes what is there.
    recordBuildPolicyProvenance(appRoot, appRoot);
    // Changed after the build: same file, different policy, so the marker's hash no longer describes it.
    await write(path.join(appRoot, "config.mjs"), 'export default { "halalAI": { "categories": { "music": "allow", "dance": "allow" } } };\n');

    const policy = await loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) });

    expect(policy.halalAI?.categories).toEqual({ music: "block" });
  });
});

describe("which build output a deployment reads", () => {
  it("prefers the output the current build wrote over a stale one in a default name", async () => {
    const root = await makeRoot();
    const appRoot = path.join(root, "app");
    await write(path.join(appRoot, "package.json"), JSON.stringify({ name: "stale", private: true, type: "module" }));
    await mkdir(path.join(appRoot, "node_modules", "resuxjs", "dist", "halal-core"), { recursive: true });
    // The stale output from an earlier build: no marker, and a laxer policy than the project ships today.
    await write(path.join(appRoot, ".output", "server", "config.mjs"), LAXER);
    // The current build: `.build-out`, recorded by the build itself.
    await write(path.join(appRoot, ".build-out", "server", "config.mjs"), HARDER);
    recordBuildPolicyProvenance(appRoot, path.join(appRoot, ".build-out", "server"));

    const policy = await loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) });

    expect(policy.halalAI?.categories).toEqual({ music: "block" });
  });

  it("reads a declared output that has no marker, and says which directory it read", async () => {
    const root = await makeRoot();
    const appRoot = path.join(root, "app");
    await write(path.join(appRoot, "package.json"), JSON.stringify({ name: "legacy", private: true, type: "module" }));
    await mkdir(path.join(appRoot, "node_modules", "resuxjs", "dist", "halal-core"), { recursive: true });
    await write(path.join(appRoot, ".resux", "server", "config.mjs"), HARDER);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const policy = await loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) });

    // An artifact from a build that predates provenance still enforces the policy it shipped...
    expect(policy.halalAI?.categories).toEqual({ music: "block" });
    // ...and the start names the directory it took it from instead of going quiet.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(path.join(".resux", "server"));
    expect(String(warn.mock.calls[0][0])).toContain("no provenance marker");
  });

  it("says nothing when the build recorded where it wrote", async () => {
    const root = await makeRoot();
    const appRoot = path.join(root, "app");
    await write(path.join(appRoot, "package.json"), JSON.stringify({ name: "current", private: true, type: "module" }));
    await mkdir(path.join(appRoot, "node_modules", "resuxjs", "dist", "halal-core"), { recursive: true });
    await write(path.join(appRoot, ".resux", "server", "config.mjs"), HARDER);
    recordBuildPolicyProvenance(appRoot, path.join(appRoot, ".resux", "server"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const policy = await loadProjectPolicy(appRoot, { moduleDir: moduleDirOf(appRoot) });

    expect(policy.halalAI?.categories).toEqual({ music: "block" });
    expect(warn).not.toHaveBeenCalled();
  });
});
