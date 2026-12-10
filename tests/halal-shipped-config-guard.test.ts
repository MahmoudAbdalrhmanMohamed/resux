import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/enforce.js";

// A deployment reads its halal policy from the compiled config the build shipped. A build that drops the policy would
// deploy a site that scans on defaults or refuses everything, so the build stops and names the file it looked in.
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function rawChunkFor(config: Record<string, unknown>): string {
  const source = `export default ${JSON.stringify(config, null, 2)};`;
  return `// ROLLUP_NO_REPLACE \n const config = ${JSON.stringify(source)};\n\nexport { config as default };\n`;
}

async function appWith(sourceConfig: string, shipped?: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-shipped-guard-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  await writeFile(path.join(root, "resux.config.ts"), sourceConfig);
  const serverDir = path.join(root, ".output", "server");
  await mkdir(serverDir, { recursive: true });
  await writeFile(path.join(serverDir, "index.mjs"), "export const handler = () => 'ok';\n");
  if (shipped) {
    const chunk = path.join(serverDir, "chunks", "raw", "config.mjs");
    await mkdir(path.dirname(chunk), { recursive: true });
    await writeFile(chunk, rawChunkFor(shipped));
  }
  return root;
}

/** Runs the guard and reports the exit code it asked for, or null when the build continued. */
async function exitCodeFor(root: string, outDir?: string): Promise<number | null> {
  const codes: number[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  try {
    await enforceBuiltOutputGuard(root, outDir);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return codes.length ? codes[codes.length - 1] : null;
}

describe("shipped halal policy at build time", () => {
  it("fails the build when the compiled config dropped the project's policy, naming the file", async () => {
    const root = await appWith(
      'export default { projectType: "portfolio", halalAI: { categories: { gambling: "block" } } };\n',
      { projectType: "portfolio" },
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation(((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    }) as never);

    expect(await exitCodeFor(root)).toBe(1);
    const shipped = path.join(root, ".output", "server", "chunks", "raw", "config.mjs");
    expect(errors.join("\n")).toContain(shipped);
  });

  it("fails the build when the compiled config is missing altogether", async () => {
    const root = await appWith('export default { projectType: "portfolio" };\n');
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation(((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    }) as never);

    expect(await exitCodeFor(root)).toBe(1);
    expect(errors.join("\n")).toContain(path.join(root, ".output", "server", "chunks", "raw", "config.mjs"));
  });

  it("lets the build through when the compiled config carries the same policy", async () => {
    const root = await appWith('export default { projectType: "portfolio" };\n', { projectType: "portfolio" });
    expect(await exitCodeFor(root)).toBeNull();
  });

  it("does not check a project that has no halal policy to ship", async () => {
    const root = await appWith('export default { projectName: "probe-app" };\n');
    expect(await exitCodeFor(root)).toBeNull();
  });

  it("checks the compile directory it is handed, not only the Nitro copy", async () => {
    // The caller chose this directory; the Nitro output has no compiled config. The policy is still shipped, so the
    // build continues.
    const root = await appWith('export default { projectType: "portfolio" };\n');
    const custom = path.join(root, ".custom");
    await mkdir(path.join(custom, "server"), { recursive: true });
    await writeFile(path.join(custom, "server", "config.mjs"), `export default ${JSON.stringify({ projectType: "portfolio" }, null, 2)};\n`);
    expect(await exitCodeFor(root, custom)).toBeNull();
  });

  it("names the halal file that declared the policy when the compiled config lacks it", async () => {
    const root = await appWith('export default { projectName: "probe-app" };\n', { projectName: "probe-app" });
    await writeFile(
      path.join(root, "resux.halal.config.ts"),
      'export default { halalAI: { categories: { gambling: "block" } } };\n',
    );
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation(((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    }) as never);

    expect(await exitCodeFor(root)).toBe(1);
    expect(errors.join("\n")).toContain(path.join(root, "resux.halal.config.ts"));
  });
});
