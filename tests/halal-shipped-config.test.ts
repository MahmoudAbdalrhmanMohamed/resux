import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadProjectPolicy } from "../src/halal-core/config.js";

// A deployment has no resux.config: the policy it enforces is the compiled copy the build shipped. These cases start the
// process somewhere else, put a permissive config in that working directory, and check that the shipped policy is what
// answers. The build side is in halal-shipped-config-guard.test.ts.
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** The chunk a Nitro build writes: the config module's source, exported as a string. */
function rawChunkFor(config: Record<string, unknown>): string {
  const source = `export default ${JSON.stringify(config, null, 2)};`;
  return `// ROLLUP_NO_REPLACE \n const config = ${JSON.stringify(source)};\n\nexport { config as default };\n`;
}

/** A fake deployment root: `.output/server/chunks/raw/config.mjs`, as the build leaves it. */
async function deploymentWith(config: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-config-"));
  roots.push(root);
  const chunk = path.join(root, ".output", "server", "chunks", "raw", "config.mjs");
  await mkdir(path.dirname(chunk), { recursive: true });
  await writeFile(chunk, rawChunkFor(config));
  return root;
}

/** Where the framework module sits inside that deployment, which is what anchors the lookup. */
function moduleDirIn(root: string): string {
  return path.join(root, ".output", "server", "node_modules", "resuxjs", "dist", "halal-core");
}

async function dirWith(configSource: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-config-cwd-"));
  roots.push(root);
  await writeFile(path.join(root, "resux.config.ts"), configSource);
  return root;
}

describe("halal policy in a deployment", () => {
  it("reads the policy from the config the build shipped", async () => {
    const root = await deploymentWith({ halalAI: { categories: { gambling: "allow" } } });
    const policy = await loadProjectPolicy(root, { moduleDir: moduleDirIn(root) });
    expect(policy.halalAI?.categories?.gambling).toBe("allow");
  });

  it("keeps the shipped policy when the process is started in a directory with a permissive config", async () => {
    const root = await deploymentWith({ halalAI: { categories: { gambling: "block" } } });
    const elsewhere = await dirWith('export default { halalAI: { categories: { gambling: "allow" } } };\n');

    const policy = await loadProjectPolicy(elsewhere, { moduleDir: moduleDirIn(root) });

    expect(policy.halalAI?.categories?.gambling).toBe("block");
  });

  it("still reads the project's own config when the framework runs from a source tree", async () => {
    const project = await dirWith('export default { halalAI: { categories: { gambling: "warn" } } };\n');
    const policy = await loadProjectPolicy(project, { moduleDir: path.join(project, "node_modules", "resuxjs", "dist", "halal-core") });
    expect(policy.halalAI?.categories?.gambling).toBe("warn");
  });
});
