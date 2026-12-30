import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";

// A page's import of a project module is compiled into a copy under .resux/server/imported/ so the server can import it
// from Node. The copy was produced for .ts, .tsx, .js and .jsx only; every other extension fell through to a file:// URL
// of the file on the machine that built it. The bundled server build then called that specifier external - it starts
// with neither "." nor "/" and contains no node_modules - and shipped it, so the artifact named a path that exists only
// on the builder. On a deployment that is an import error on every route, and nothing fails at build time.

const MARKER = `__resux_project_module_${Math.random().toString(36).slice(2, 8)}`;

async function buildApp() {
  const root = path.join(os.tmpdir(), `resux-project-module-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "utils"), { recursive: true });
  // A plain .mjs project module, which is the shape the storefront shipped: not TypeScript, so nothing to compile, and
  // therefore the extension the copy list did not name.
  await writeFile(
    path.join(root, "utils", "state.mjs"),
    `const g = globalThis;\ng["${MARKER}"] = (g["${MARKER}"] ?? 0) + 1;\nexport const state = { quote: "pending" };\n`,
  );
  // A CommonJS project module, the other half of the same list.
  // A JSON project module: the third shape of the same defect.
  await writeFile(path.join(root, "utils", "data.json"), `{ "price": 42 }\n`);
  await writeFile(
    path.join(root, "utils", "legacy.cjs"),
    `module.exports = { legacy: true };\n`,
  );
  // The same three shapes written relatively, from a second page. A test named "never reaches the bundle as a file URL"
  // has to fail for any spelling, and the prefixed one is not the only spelling a project uses.
  await writeFile(
    path.join(root, "pages", "relative.vue"),
    `<script setup lang="ts">
import { state } from "../utils/state.mjs";
import legacy from "../utils/legacy.cjs";
import data from "../utils/data.json";
const label = state.quote + ":" + legacy.legacy + ":" + data.price;
</script>

<template><main><p class="relative">{{ label }}</p></main></template>
`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup lang="ts">
import { state } from "~/utils/state.mjs";
import legacy from "~/utils/legacy.cjs";
import data from "~/utils/data.json";
const label = state.quote + ":" + legacy.legacy + ":" + data.price;
</script>

<template><main><p class="state">{{ label }}</p></main></template>
`,
  );
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  await linkFrameworkIntoAppRoot(root);
  await buildProject(root);
  return root;
}

async function readAllFiles(dir: string, found: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await readAllFiles(full, found);
    } else {
      found.push(full);
    }
  }
  return found;
}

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
    const componentModules = (await readAllFiles(serverDir)).filter((file) => /\/m\d+\.mjs$/.test(file));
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
