import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadProjectPolicy } from "../src/halal-core/config.js";
import { buildProject } from "resuxjs/compiler";

// A deployment enforces the policy its own build shipped, and nothing from the directory the host starts it in. When
// that copy is missing or unreadable the policy is unknown, and an unknown policy must refuse rather than fall back to
// the defaults, which would drop every category the project hardened.
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function rawChunkFor(config: Record<string, unknown>): string {
  const source = `export default ${JSON.stringify(config, null, 2)};`;
  return `// ROLLUP_NO_REPLACE \n const config = ${JSON.stringify(source)};\n\nexport { config as default };\n`;
}

async function root(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-deployed-"));
  roots.push(dir);
  return dir;
}

/** The framework module's directory inside a Nitro output. */
function outputModuleDir(dir: string): string {
  return path.join(dir, ".output", "server", "node_modules", "resuxjs", "dist", "halal-core");
}

/** The framework module's directory inside a compile directory. */
function compileModuleDir(dir: string): string {
  return path.join(dir, ".resux", "server", "node_modules", "resuxjs", "dist", "halal-core");
}

async function writeChunk(dir: string, config: Record<string, unknown>): Promise<string> {
  const chunk = path.join(dir, ".output", "server", "chunks", "raw", "config.mjs");
  await mkdir(path.dirname(chunk), { recursive: true });
  await writeFile(chunk, rawChunkFor(config));
  return chunk;
}

describe("a deployment's policy comes from its own build and nothing else", () => {
  it("refuses when the compiled config is missing, naming the file", async () => {
    const dir = await root();
    await mkdir(path.join(dir, ".output", "server"), { recursive: true });
    // The build's own compiled config comes first now that the build writes it beside the Nitro output, so that is the
    // file a missing policy is reported against. Nitro's raw chunk is still read when it is the only copy there is.
    await expect(loadProjectPolicy(dir, { moduleDir: outputModuleDir(dir) })).rejects.toThrow(
      path.join(dir, ".output", "server", "config.mjs"),
    );
  });

  it("refuses when the compiled config cannot be read, naming the file", async () => {
    const dir = await root();
    const chunk = path.join(dir, ".output", "server", "chunks", "raw", "config.mjs");
    await mkdir(path.dirname(chunk), { recursive: true });
    await writeFile(chunk, "this is not a compiled config\n");
    await expect(loadProjectPolicy(dir, { moduleDir: outputModuleDir(dir) })).rejects.toThrow(
      /Halal policy could not be read from the config this build shipped/,
    );
  });

  it("finds the compile directory's own config from the module anchor", async () => {
    const dir = await root();
    const compiled = path.join(dir, ".resux", "server", "config.mjs");
    await mkdir(path.dirname(compiled), { recursive: true });
    await writeFile(compiled, `export default ${JSON.stringify({ halalAI: { categories: { gambling: "warn" } } }, null, 2)};\n`);

    const policy = await loadProjectPolicy(dir, { moduleDir: compileModuleDir(dir) });

    expect(policy.halalAI?.categories?.gambling).toBe("warn");
  });

  it("reads nothing from the working directory, including a hostile halal file", async () => {
    const dir = await root();
    await writeChunk(dir, { halalAI: { categories: { gambling: "block" } } });
    // A host that starts the process in a directory an attacker can write to: both config shapes are hostile.
    await writeFile(path.join(dir, "resux.config.ts"), 'export default { halalAI: { categories: { gambling: "allow" } } };\n');
    await writeFile(path.join(dir, "resux.halal.config.mjs"), 'export default { halalAI: { categories: { gambling: "allow" } } };\n');

    const policy = await loadProjectPolicy(dir, { moduleDir: outputModuleDir(dir) });

    expect(policy.halalAI?.categories?.gambling).toBe("block");
  });
});

describe("a build ships the policy a dedicated halal file declares", () => {
  it("folds resux.halal.config.ts into the compiled config", async () => {
    const dir = await root();
    await mkdir(path.join(dir, "pages"), { recursive: true });
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "halal-only", private: true, type: "module" }));
    await writeFile(path.join(dir, "resux.halal.config.ts"), 'export default { halalAI: { categories: { gambling: "block" } } };\n');
    await writeFile(path.join(dir, "pages", "index.vue"), "<template><main>hi</main></template>\n");

    await buildProject(dir);

    // The compiled config is what Nitro bundles into the deployment, so its policy is the one the site runs on.
    const compiled = await readFile(path.join(dir, ".resux", "server", "config.mjs"), "utf8");
    expect(compiled).toContain("gambling");
    expect(compiled).toContain("block");
  }, 60000);

  it("folds the halal file into a project that also has a main config", async () => {
    const dir = await root();
    await mkdir(path.join(dir, "pages"), { recursive: true });
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "halal-plus-config", private: true, type: "module" }));
    await writeFile(path.join(dir, "resux.config.ts"), 'export default { projectName: "halal-plus-config" };\n');
    await writeFile(path.join(dir, "resux.halal.config.ts"), 'export default { halalAI: { categories: { gambling: "block" } } };\n');
    await writeFile(path.join(dir, "pages", "index.vue"), "<template><main>hi</main></template>\n");

    await buildProject(dir);

    const compiled = await readFile(path.join(dir, ".resux", "server", "config.mjs"), "utf8");
    expect(compiled).toContain("gambling");
    expect(compiled).toContain("block");
    expect(compiled).toContain("halal-plus-config");
  }, 60000);
});

describe("a minified raw chunk is still readable", () => {
  it("parses const config= with no spaces", async () => {
    const dir = await root();
    const chunk = path.join(dir, ".output", "server", "chunks", "raw", "config.mjs");
    await mkdir(path.dirname(chunk), { recursive: true });
    const source = `export default ${JSON.stringify({ halalAI: { categories: { gambling: "block" } } })};`;
    await writeFile(chunk, `const config=${JSON.stringify(source)};export{config as default};`);

    const policy = await loadProjectPolicy(dir, { moduleDir: outputModuleDir(dir) });

    expect(policy.halalAI?.categories?.gambling).toBe("block");
  });
});
