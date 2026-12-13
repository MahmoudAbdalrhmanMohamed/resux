import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { runHalalCheck } from "../src/halal-core/cli/check.js";

// The scan knows `.resux`, `.output` and `.nitro` by name. A project that builds into another directory - `buildDir:
// ".build-out"` - had everything the framework emits read as if the developer wrote it: the client runtime with its
// joined arrays, the server bundle, the manifests. A fresh app's build was refused with a review requirement on the
// framework's own runtime chunk because of it.
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-build-dir-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "build-dir", private: true, type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>served</main></template>");
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, "utf8");
  }
  return root;
}

function scannedFiles(root: string, options?: { buildDir?: string }): string[] {
  const scanned = scanProject(root, options) as { contentTexts?: { file: string }[] };
  return (scanned.contentTexts ?? []).map((entry) => entry.file);
}

describe("a project that builds into its own directory", () => {
  it("does not read what the framework wrote there", async () => {
    const root = await project({
      ".build-out/server/index.mjs": "const bundled = 1;\n",
      ".build-out/public/__resux/chunks/runtime-client-ABC.mjs": "const runtime = 1;\n",
    });

    const files = scannedFiles(root, { buildDir: ".build-out" });
    expect(files.some((file) => file.startsWith(".build-out/"))).toBe(false);
    // The project's own source is still scanned.
    expect(files).toContain("pages/index.vue");
  });

  it("takes the build directory with or without a leading ./ and a trailing slash", async () => {
    // The normalizer strips both, so a caller that passes "./.build-out/" is not silently ignored.
    const root = await project({ ".build-out/server/index.mjs": "const bundled = 1;\n" });
    for (const buildDir of [".build-out", "./.build-out", ".build-out/", "./.build-out/"]) {
      const files = scannedFiles(root, { buildDir });
      expect(files.some((file) => file.startsWith(".build-out/")), buildDir).toBe(false);
    }
  });

  it("is skipped through the real entry point, not only when the function is called directly", async () => {
    // The wiring is what the original bug needed: `halal check` resolves the build directory and has to pass it on. With
    // the option dropped at that call site, this project is refused with a review requirement on the framework's own
    // runtime chunk, which is exactly how the defect survived - it only shows on a second build.
    const root = await project({
      ".build-out/public/__resux/chunks/runtime-client-DFf6zzdI.mjs":
        "const s=[hc(gc(e,`href`),t),n===null?`-`:n,gc(e,`integrity`)||``].join(` `);\n",
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await runHalalCheck(root, path.join(root, ".build-out"))).toBe(true);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("reads a directory of that name when it is not the configured build directory", async () => {
    // The rule is "this is the build directory this project configured", not "this name looks generated". A project
    // with a folder called .build-out that it writes itself keeps it scanned.
    const root = await project({ ".build-out/notes.mjs": "export const note = 1;\n" });

    expect(scannedFiles(root)).toContain(".build-out/notes.mjs");
  });
});
