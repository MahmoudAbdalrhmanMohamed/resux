import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { previewNeedsBuild } from "../src/cli.js";

// A deploy artifact carries the server without the build directory, so `<outDir>/manifest.json` is not there. Rebuilding
// is the safe answer - the client assets cannot be checked without it - but doing it in silence reads as a slow start.
// These pin the words, not just the boolean.

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function artifact(withManifest: boolean, manifestContents?: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-preview-"));
  roots.push(root);
  await mkdir(path.join(root, "server"), { recursive: true });
  await mkdir(path.join(root, "client"), { recursive: true });
  await writeFile(path.join(root, "server", "manifest.mjs"), "export default {};");
  if (withManifest) {
    await writeFile(path.join(root, "manifest.json"), manifestContents ?? "{}");
  }
  return root;
}

function warnings(run: () => Promise<unknown>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  });
  return run().then(() => lines, (error) => { throw error; }).finally(() => spy.mockRestore());
}

describe("preview on an artifact with no build manifest", () => {
  it("says it is rebuilding and what would avoid it", async () => {
    const root = await artifact(false);
    let needs = false;
    const lines = await warnings(async () => { needs = await previewNeedsBuild(root, { vite: "build", server: "bundle" }); });
    expect(needs).toBe(true);
    const said = lines.join("\n");
    expect(said).toContain("no manifest.json");
    expect(said).toContain("rebuilt");
    expect(said).toContain("Ship the build directory");
  });

  it("says why when the manifest cannot be read", async () => {
    const root = await artifact(true, "{ not json");
    let needs = false;
    const lines = await warnings(async () => { needs = await previewNeedsBuild(root, { vite: "build", server: "bundle" }); });
    expect(needs).toBe(true);
    expect(lines.join("\n")).toContain("could not be read");
  });

  it("stays quiet when the artifact is complete", async () => {
    const root = await artifact(true, JSON.stringify({ features: { vite: "build", server: "bundle" }, components: [], plugins: [], middleware: [], vueIslands: [] }));
    await writeFile(path.join(root, "client", "runtime-client.mjs"), "");
    await writeFile(path.join(root, "client", "client-enhancements.mjs"), "");
    let needs = true;
    const lines = await warnings(async () => { needs = await previewNeedsBuild(root, { vite: "build", server: "bundle" }); });
    expect(needs).toBe(false);
    expect(lines).toHaveLength(0);
  });
});
