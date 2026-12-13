import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertResuxServerManifest, ensureResuxClientAssets, ensureResuxServerPayload } from "../src/deploy/common.js";

// The deploy post-build step copied the build's client and server output from the default .resux, so a project with
// its own buildDir failed after a successful build with a message about .resux. It reads from the directory the build
// wrote to, and the message names the directory it searched.

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWithBuildDir(dir: string): Promise<{ appRoot: string; outDir: string }> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-build-dir-"));
  roots.push(appRoot);
  const outDir = path.join(appRoot, dir);
  await mkdir(path.join(outDir, "client"), { recursive: true });
  await mkdir(path.join(outDir, "server"), { recursive: true });
  await writeFile(path.join(outDir, "client", "runtime-client.mjs"), "export {};\n");
  await writeFile(path.join(outDir, "server", "config.mjs"), "export default {};\n");
  return { appRoot, outDir };
}

describe("deploy post-build with a configured buildDir", () => {
  it("copies the client assets from the configured build directory", async () => {
    const { appRoot, outDir } = await appWithBuildDir(".build-out");
    const root = path.join(appRoot, ".output");
    await mkdir(root, { recursive: true });
    await ensureResuxClientAssets(appRoot, [{ root, target: path.join(root, "public", "__resux") }], outDir);
    expect(await readFile(path.join(root, "public", "__resux", "runtime-client.mjs"), "utf8")).toContain("export");
  });

  it("copies the server payload and finds the server manifest there", async () => {
    const { appRoot, outDir } = await appWithBuildDir(".build-out");
    const target = path.join(appRoot, "fn", ".resux", "server");
    await ensureResuxServerPayload(appRoot, [target], outDir);
    expect(await readFile(path.join(target, "config.mjs"), "utf8")).toContain("export");
    await expect(assertResuxServerManifest(appRoot, outDir)).resolves.toBeUndefined();
  });

  it("still defaults to .resux", async () => {
    const { appRoot } = await appWithBuildDir(".resux");
    await expect(assertResuxServerManifest(appRoot)).resolves.toBeUndefined();
  });

  it("names the directory it looked in when the output is missing", async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-build-dir-"));
    roots.push(appRoot);
    const root = path.join(appRoot, ".output");
    await mkdir(root, { recursive: true });
    const error = await ensureResuxClientAssets(appRoot, [{ root, target: path.join(root, "x") }], path.join(appRoot, ".build-out")).catch((e) => e);
    expect(String(error.message)).toContain(".build-out");
    expect(String(error.message)).toContain("buildDir");
    expect(String(error.message)).not.toContain(".resux/client");
  });
});
