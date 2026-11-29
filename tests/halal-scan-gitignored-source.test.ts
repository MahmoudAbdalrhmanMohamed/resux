import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-srcdirs-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const scanned = (root: string) =>
  [...new Set(scanProject(root).contentTexts.map((entry) => entry.file))].sort();
const BAD = "<template><p>Play at our online casino</p></template>";

describe("Halal scan of gitignored and build/dist files inside source folders", () => {
  it.each(["pages", "components", "layouts", "server", "plugins", "middleware", "islands", "composables", "utils", "shared"])(
    "scans a gitignored file in %s",
    async (dir) => {
      const root = await project({ ".gitignore": `${dir}/secret.vue\n`, [`${dir}/secret.vue`]: BAD });
      expect(scanned(root)).toEqual([`${dir}/secret.vue`]);
    },
  );

  it("scans a whole gitignored source folder", async () => {
    const root = await project({ ".gitignore": "pages\n", "pages/x.vue": BAD });
    expect(scanned(root)).toEqual(["pages/x.vue"]);
  });

  it("scans folders named build and dist under source folders", async () => {
    const root = await project({
      "pages/build/x.vue": BAD,
      "components/dist/Y.vue": BAD,
      "server/api/build/z.ts": "export default () => 'casino'",
      "utils/dist/u.ts": "export const x = 'casino'",
    });
    expect(scanned(root)).toEqual(["components/dist/Y.vue", "pages/build/x.vue", "server/api/build/z.ts", "utils/dist/u.ts"]);
  });

  it("blocks a project that hides casino text in a gitignored page", async () => {
    const root = await project({ ".gitignore": "pages/x.vue\n", "pages/x.vue": BAD });
    const result = evaluateRules(scanProject(root), { projectType: undefined } as never);
    expect(result.status).toBe("blocked");
  });

  it("still skips node_modules, .git and output folders inside source folders", async () => {
    const root = await project({
      "pages/node_modules/a.vue": BAD,
      "pages/.output/b.vue": BAD,
      "pages/.nitro/c.vue": BAD,
      "pages/.git/d.vue": BAD,
      "pages/ok.vue": "<template><p>hi</p></template>",
    });
    expect(scanned(root)).toEqual(["pages/ok.vue"]);
  });

  it("keeps skipping gitignored files and build/dist outside source folders", async () => {
    const root = await project({
      ".gitignore": "notes/\n",
      "notes/a.md": "casino",
      "build/b.js": "casino",
      "dist/c.js": "casino",
      "pages/ok.vue": "<template><p>hi</p></template>",
    });
    expect(scanned(root)).toEqual(["pages/ok.vue"]);
  });
});
