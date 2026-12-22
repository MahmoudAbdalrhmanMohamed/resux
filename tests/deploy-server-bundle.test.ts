import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureResuxServerBundle } from "../src/deploy/common.js";

// A bundled-server target imported the plain server manifest, whose island renderers are dynamic imports of modules the
// bundler never saw, so a Vue island arrived unrendered on the deployment while the node target rendered it. The deploy
// now ships the compiled SSR bundle (outDir/server-bundle), which the runtime prefers over the plain manifest. This test
// covers the copy that makes that true; the deployment probes cover the rendering.

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWithBundle(): Promise<{ appRoot: string; outDir: string }> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-server-bundle-"));
  roots.push(appRoot);
  const outDir = path.join(appRoot, ".resux");
  await mkdir(path.join(outDir, "server-bundle"), { recursive: true });
  await writeFile(
    path.join(outDir, "server-bundle", "index.mjs"),
    "export const vueIslandRenderers = { CounterIsland: () => null };\n",
  );
  return { appRoot, outDir };
}

describe("deploy ships the compiled SSR bundle", () => {
  it("copies server-bundle into every function root", async () => {
    const { appRoot, outDir } = await appWithBundle();
    const targets = [
      path.join(appRoot, ".vercel", "output", "functions", "[...].func", ".resux", "server-bundle"),
      path.join(appRoot, ".vercel", "output", "functions", "api.func", ".resux", "server-bundle"),
    ];
    await ensureResuxServerBundle(appRoot, targets, outDir);
    for (const target of targets) {
      const copied = await readFile(path.join(target, "index.mjs"), "utf8");
      expect(copied).toContain("vueIslandRenderers");
    }
  });

  it("copies from a configured build directory, not the default one", async () => {
    const { appRoot, outDir } = await appWithBundle();
    const custom = path.join(appRoot, "dist-resux");
    await mkdir(path.join(custom, "server-bundle"), { recursive: true });
    await writeFile(path.join(custom, "server-bundle", "index.mjs"), "export const fromCustom = true;\n");
    const target = path.join(appRoot, "fn", ".resux", "server-bundle");
    await ensureResuxServerBundle(appRoot, [target], custom);
    expect(await readFile(path.join(target, "index.mjs"), "utf8")).toContain("fromCustom");
    // and the default directory is left alone
    await expect(readFile(path.join(appRoot, "fn", ".resux", "server-bundle", "index.mjs"), "utf8")).resolves.toContain("fromCustom");
    expect(outDir.endsWith(".resux")).toBe(true);
  });

  it("does nothing when the build produced no bundle", async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-no-bundle-"));
    roots.push(appRoot);
    const target = path.join(appRoot, "fn", ".resux", "server-bundle");
    await expect(ensureResuxServerBundle(appRoot, [target])).resolves.toBeUndefined();
    await expect(readFile(path.join(target, "index.mjs"), "utf8")).rejects.toThrow();
  });
});
