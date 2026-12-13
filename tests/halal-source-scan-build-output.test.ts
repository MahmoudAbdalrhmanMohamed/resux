import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";

// A custom Nitro buildDir is not `.output` and is not the resux build directory either, so nothing excluded it from the
// SOURCE scan: the prerender bundle the build wrote into `.build-out/prerender/index.mjs` was read as project text, and
// nitropack's own joined arrays and String.fromCharCode came back as review requirements on code nobody wrote. Build and
// dev then refused each other, and the only escape was deleting the directory the build had just written.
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

describe("the source scan and a build directory it was not told about", () => {
  it("does not read the Nitro build directory the project configured", async () => {
    const root = await app({
      "nitro.config.ts": 'export default { buildDir: ".build-out" };\n',
      ".build-out/prerender/index.mjs": NITRO_BUNDLE,
      "pages/index.vue": "<template><main>ok</main></template>\n",
    });

    const scanned = scanProject(root);
    expect(scanned.dynamicFindings).toEqual([]);
    expect(scanned.contentTexts.some((entry) => entry.file.startsWith(".build-out/"))).toBe(false);
    // The project's own source is still read.
    expect(scanned.contentTexts.some((entry) => entry.file === "pages/index.vue")).toBe(true);
  });

  // The directory a project did not name is read, because the rule that decided by shape alone also skipped the
  // project's own code: `app/server/index.mjs` and `api/server/index.mjs` look exactly like a bundle from the outside,
  // and a scan that silently skips source is worse than one that reviews a build it was not told about.
  it("still reads hand-written code in a directory that looks like a build output", async () => {
    const root = await app({
      "app/server/index.mjs": NITRO_BUNDLE,
      "api/server/index.mjs": NITRO_BUNDLE,
      "pages/index.vue": "<template><main>ok</main></template>\n",
    });

    const scanned = scanProject(root);
    expect(scanned.contentTexts.some((entry) => entry.file === "app/server/index.mjs")).toBe(true);
    expect(scanned.contentTexts.some((entry) => entry.file === "api/server/index.mjs")).toBe(true);
    const flagged = [...new Set(scanned.dynamicFindings.map((finding) => finding.file))].sort();
    expect(flagged).toEqual(["api/server/index.mjs", "app/server/index.mjs"]);
  });

  it("still flags a construct the project wrote itself", async () => {
    const root = await app({
      "pages/index.vue": "<template><main>ok</main></template>\n",
      "utils/build.ts": "export function f(a: string[], b: string[]) { return [a, ...b].join(':'); }\n",
    });

    const scanned = scanProject(root);
    expect(scanned.dynamicFindings.map((finding) => finding.file)).toContain("utils/build.ts");
  });
});
