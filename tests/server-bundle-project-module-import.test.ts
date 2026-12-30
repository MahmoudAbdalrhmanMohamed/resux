import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildFixtureApp, readAllFiles } from "./helpers/fixture-app.js";

// A page's import of a project module is compiled into a copy under .resux/server/imported/ so the server can import it
// from Node. The copy was produced for .ts, .tsx, .js and .jsx only; every other extension fell through to a file:// URL
// of the file on the machine that built it. The bundled server build then called that specifier external - it starts
// with neither "." nor "/" and contains no node_modules - and shipped it, so the artifact named a path that exists only
// on the builder. On a deployment that is an import error on every route, and nothing fails at build time.

const MARKER = `__resux_project_module_${Math.random().toString(36).slice(2, 8)}`;

const appFiles = (): Record<string, string> => ({
  // A plain .mjs project module, which is the shape the storefront shipped: not TypeScript, so nothing to compile, and
  // therefore the extension the copy list did not name.
  "utils/state.mjs": `const g = globalThis;\ng["${MARKER}"] = (g["${MARKER}"] ?? 0) + 1;\nexport const state = { quote: "pending" };\n`,
  // A JSON project module: the third shape of the same defect.
  "utils/data.json": `{ "price": 42 }\n`,
  // A CommonJS project module, the other half of the same list.
  "utils/legacy.cjs": `module.exports = { legacy: true };\n`,
  "pages/index.vue": `<script setup lang="ts">
import { state } from "~/utils/state.mjs";
import legacy from "~/utils/legacy.cjs";
import data from "~/utils/data.json";
const label = state.quote + ":" + legacy.legacy + ":" + data.price;
</script>

<template><main><p class="state">{{ label }}</p></main></template>
`,
  // The same three shapes written relatively, from a second page. A test named "never reaches the bundle as a file URL"
  // has to fail for any spelling, and the prefixed one is not the only spelling a project uses.
  "pages/relative.vue": `<script setup lang="ts">
import { state } from "../utils/state.mjs";
import legacy from "../utils/legacy.cjs";
import data from "../utils/data.json";
const label = state.quote + ":" + legacy.legacy + ":" + data.price;
</script>

<template><main><p class="relative">{{ label }}</p></main></template>
`,
});

const buildApp = (): Promise<string> => buildFixtureApp("resux-project-module", appFiles());

describe("a project module a page imports", () => {
  it("never reaches the bundle as a file URL of the machine that built it", async () => {
    const root = await buildApp();
    const bundleDir = path.join(root, ".resux", "server-bundle");
    const offenders: string[] = [];
    for (const file of await readAllFiles(bundleDir)) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/from\s*["'](file:[^"']+)["']/g)) {
        offenders.push(`${path.relative(bundleDir, file)}: ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 180_000);

  it("is compiled into a copy the page's server module imports", async () => {
    const root = await buildApp();
    const serverDir = path.join(root, ".resux", "server");
    // path.basename, not a regex over the whole path: a Windows runner hands back path.join paths, so a pattern
    // written with "/" matches nothing there and the filter empties without saying so - the assertion below then
    // fails on a platform where the product is fine.
    const componentModules = (await readAllFiles(serverDir)).filter((file) => /^m\d+\.mjs$/.test(path.basename(file)));
    expect(componentModules.length).toBeGreaterThan(0);
    const imports = componentModules.map(async (file) => readFile(file, "utf8"));
    const source = (await Promise.all(imports)).join("\n");
    expect(source).not.toContain("file://");
    expect(source).toContain("./imported/utils/state.mjs");
    expect(source).toContain("./imported/utils/legacy.cjs");
    expect(source).toContain("imported-data/utils/data.json");
    // The relative spelling of the same three, staged the same way.
    expect(source).toContain("./imported/utils/state.mjs");
    expect(source).toContain("imported-data/utils/data.json");
  }, 180_000);
});
