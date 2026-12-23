import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureResuxServerPayload } from "../src/deploy/common.js";
import { previewNeedsBuild } from "../src/cli.js";

// The build manifest is written beside the server, not inside it, so copying `server` alone shipped an artifact whose
// `.resux` directory had no `manifest.json`. The runtime no longer reads it, but `resux preview` does: without it,
// previewing a deploy artifact rebuilds the project instead of serving what was built.

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function buildOutput(manifest: string | null): Promise<string> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-manifest-payload-"));
  roots.push(appRoot);
  await mkdir(path.join(appRoot, ".resux", "server"), { recursive: true });
  await writeFile(path.join(appRoot, ".resux", "server", "manifest.mjs"), "export default {};\n", "utf8");
  await writeFile(path.join(appRoot, ".resux", "server", "config.mjs"), "export default {};\n", "utf8");
  await mkdir(path.join(appRoot, ".resux", "client"), { recursive: true });
  await writeFile(path.join(appRoot, ".resux", "client", "runtime-client.mjs"), "export {};\n", "utf8");
  await writeFile(path.join(appRoot, ".resux", "client", "client-enhancements.mjs"), "export {};\n", "utf8");
  if (manifest !== null) {
    await writeFile(path.join(appRoot, ".resux", "manifest.json"), manifest, "utf8");
  }
  return appRoot;
}

describe("a deploy artifact built from the server payload", () => {
  it("carries the build manifest beside the server, so preview serves it instead of rebuilding", async () => {
    // The manifest an artifact is built with: the features it was built for and nothing else to carry.
    const manifest = JSON.stringify({ features: { vite: "build", server: "bundle" }, routes: [], components: [], plugins: [], middleware: [], vueIslands: [] });
    const appRoot = await buildOutput(manifest);
    const functionRoot = path.join(appRoot, ".netlify", "functions-internal", "index");
    const target = path.join(functionRoot, ".resux", "server");

    await ensureResuxServerPayload(appRoot, [target]);

    // The server itself still lands where it did.
    expect((await stat(path.join(target, "manifest.mjs"))).isFile()).toBe(true);
    // And the manifest lands beside it, byte for byte.
    const copied = path.join(functionRoot, ".resux", "manifest.json");
    expect(await readFile(copied, "utf8")).toBe(manifest);

    // Which is the whole point: preview no longer decides it has to rebuild. The client assets are put where the
    // deploy's own client step puts them, so the only thing under test here is the manifest the payload step now ships.
    const functionResux = path.join(functionRoot, ".resux");
    await mkdir(path.join(functionResux, "client"), { recursive: true });
    await writeFile(path.join(functionResux, "client", "runtime-client.mjs"), "export {};\n", "utf8");
    await writeFile(path.join(functionResux, "client", "client-enhancements.mjs"), "export {};\n", "utf8");
    expect(await previewNeedsBuild(functionResux, { vite: "build", server: "bundle" })).toBe(false);
  }, 120_000);

  it("copies no manifest when the build wrote none, and still copies the server", async () => {
    const appRoot = await buildOutput(null);
    const functionRoot = path.join(appRoot, "fn");
    const target = path.join(functionRoot, ".resux", "server");

    await ensureResuxServerPayload(appRoot, [target]);

    expect((await stat(path.join(target, "manifest.mjs"))).isFile()).toBe(true);
    await expect(stat(path.join(functionRoot, ".resux", "manifest.json"))).rejects.toThrow();
  }, 120_000);
});
