import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";

// A custom Nitro buildDir is not `.output` and is not the resux build directory either, so nothing excluded it from the
// SOURCE scan: the prerender bundle the build wrote into `.build-out/prerender/index.mjs` was read as project text, and
// nitropack's own joined arrays and String.fromCharCode came back as review requirements on code nobody wrote.
//
// The first fix for that excluded any top-level directory that had the shape of a build output, and it skipped hand-written
// code: `app/server/index.mjs`, `api/server/index.mjs`, `functions/prerender/index.mjs` and `src/server/chunks/x.mjs`
// stopped being scanned at all. Shape cannot tell a build output from a source tree, so only a directory something
// declares is excluded now - the default names, the resux build directory, and the Nitro build directory the project
// configured - and a directory nobody configured is scanned.
const NITRO_BUNDLE = 'const p = [_hashedPath, ..._headers].join(":");\nconst c = String.fromCharCode(Number.parseInt(hex, 16));\n';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function app(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-scan-build-out-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "build-out", private: true, type: "module" }));
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, "utf8");
  }
  return root;
}

function scanned(root: string, options?: { buildDir?: string }) {
  const result = scanProject(root, options);
  return { files: result.contentTexts.map((entry) => entry.file), findings: result.dynamicFindings.map((finding) => finding.file) };
}

describe("hand-written code that happens to sit in a build-shaped directory", () => {
  // Each of these was skipped once the shape rule went in, and each is a directory a project writes code in.
  for (const file of ["app/server/index.mjs", "api/server/index.mjs", "functions/prerender/index.mjs", "src/server/chunks/x.mjs"]) {
    it(`scans and flags ${file}`, async () => {
      const root = await app({ [file]: NITRO_BUNDLE, "pages/index.vue": "<template><main>ok</main></template>\n" });

      const result = scanned(root);
      expect(result.files).toContain(file);
      expect(result.findings).toContain(file);
    });
  }
});

describe("the build directories a project declares", () => {
  it("does not read the Nitro build directory the project configured", async () => {
    const root = await app({
      "nitro.config.ts": 'export default { buildDir: ".build-out" };\n',
      ".build-out/prerender/index.mjs": NITRO_BUNDLE,
      "pages/index.vue": "<template><main>ok</main></template>\n",
    });

    const result = scanned(root);
    expect(result.findings).toEqual([]);
    expect(result.files.some((file) => file.startsWith(".build-out/"))).toBe(false);
    expect(result.files).toContain("pages/index.vue");
  });

  it("does not read a nested build directory the project configured", async () => {
    // The case that pins the config read rather than the shape rule: `zzz/app` has no build-shaped layout in the fixture
    // beyond the bundle itself, so with the read disabled it is scanned and flagged, and with it enabled it is excluded.
    const root = await app({
      "nitro.config.ts": 'export default { buildDir: "zzz/app" };\n',
      "zzz/app/server/index.mjs": NITRO_BUNDLE,
      "pages/index.vue": "<template><main>ok</main></template>\n",
    });

    const result = scanned(root);
    expect(result.findings).toEqual([]);
    expect(result.files.some((file) => file.startsWith("zzz/app/"))).toBe(false);
  });

  it("reads the build directory whatever quotes the config uses", async () => {
    for (const quoted of ["'zzz/app'", '"zzz/app"', "`zzz/app`"]) {
      const root = await app({
        "nitro.config.ts": `export default { buildDir: ${quoted} };\n`,
        "zzz/app/server/index.mjs": NITRO_BUNDLE,
        "pages/index.vue": "<template><main>ok</main></template>\n",
      });

      const result = scanned(root);
      expect(result.findings, quoted).toEqual([]);
      expect(result.files.some((file) => file.startsWith("zzz/app/")), quoted).toBe(false);
    }
  });

  it("still excludes the resux build directory the caller resolved", async () => {
    const root = await app({
      "out/server/index.mjs": NITRO_BUNDLE,
      "pages/index.vue": "<template><main>ok</main></template>\n",
    });

    const result = scanned(root, { buildDir: "out" });
    expect(result.findings).toEqual([]);
    expect(result.files.some((file) => file.startsWith("out/"))).toBe(false);
  });

  it("scans a build-shaped directory nothing declares, and flags what it finds", async () => {
    // The trade this pass makes: a bundle in a directory nobody configured is read, and the finding names it. A false
    // positive that stops a build is the safe failure; a directory silently skipped is not.
    const root = await app({
      "out-dir/server/index.mjs": NITRO_BUNDLE,
      "pages/index.vue": "<template><main>ok</main></template>\n",
    });

    const result = scanned(root);
    expect(result.files).toContain("out-dir/server/index.mjs");
    expect(result.findings).toContain("out-dir/server/index.mjs");
  });
});
