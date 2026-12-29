import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";

// A module with module-level state - a singleton, a registry, a store, a cache, a scheduler - is evaluated once per
// page, however many islands reach it and by whichever specifier. The page has one module record per URL, so the
// guarantee is structural: the module lives in one chunk file and every island entry and handler imports that file.
// It was established by trapping window.__THREE__ on a live site where two copies of three were being blamed on the
// island bundler; the duplication turned out to be two copies of three inside the app's own vendor files. This pins
// the framework's half of that, because the next change to the island bundler could break it silently: two islands
// holding two instances of a store still render, and the bug shows up as state that does not cross between them.

const MARKER = "__resux_shared_instance_probe";

async function buildTwoIslandApp() {
  const root = path.join(os.tmpdir(), `resux-island-shared-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await mkdir(path.join(root, "shared"), { recursive: true });
  // The stand-in for three: module-level state, written on evaluation.
  await writeFile(
    path.join(root, "shared", "singleton.ts"),
    `const g = globalThis as unknown as Record<string, number>;
g["${MARKER}"] = (g["${MARKER}"] ?? 0) + 1;
export const instances = () => g["${MARKER}"] ?? 0;\n`,
  );
  // Reached statically by one island and through a dynamic import by the other, which is how an island with a lazily
  // loaded scene reaches a library the rest of the page imports directly.
  await writeFile(
    path.join(root, "shared", "chain.ts"),
    `export { instances } from "./singleton";\n`,
  );
  await writeFile(
    path.join(root, "islands", "vue", "Direct.vue"),
    `<script setup lang="ts">
import { instances } from "~/shared/singleton";
</script>

<template><p class="direct">{{ instances() }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "islands", "vue", "Lazy.vue"),
    `<script setup lang="ts">
import { ref, onMounted } from "vue";
const seen = ref(0);
onMounted(async () => {
  const chain = await import("~/shared/chain");
  seen.value = chain.instances();
});
</script>

<template><p class="lazy">{{ seen }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup lang="ts">
import { instances } from "~/shared/singleton";
</script>

<template><main><p class="page">{{ instances() }}</p><VueIsland name="Direct" /><VueIsland name="Lazy" /></main></template>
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

describe("a module shared by two islands and a page", () => {
  it("is emitted once, in one chunk, and every entry imports that chunk", async () => {
    const root = await buildTwoIslandApp();
    const files = await readAllFiles(path.join(root, ".resux", "client"));
    const carrying: string[] = [];
    for (const file of files) {
      if ((await readFile(file, "utf8")).includes(MARKER)) {
        carrying.push(path.relative(path.join(root, ".resux", "client"), file));
      }
    }
    // One file holds the module's code. A second copy is a second evaluation, whatever the URLs say.
    expect(carrying.filter((file) => !file.endsWith(".map"))).toHaveLength(1);

    const manifest = await import(
      `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
    );
    const islands = manifest.vueIslands as Record<string, string>;
    expect(Object.keys(islands).sort()).toEqual(["Direct", "Lazy"]);
    // Both islands resolve to distinct entry files, and neither entry carries the module's code: each imports the one
    // chunk that does, so both share its instance.
    expect(islands.Direct).not.toBe(islands.Lazy);
    const chunk = carrying[0];
    const chunkName = path.basename(chunk);
    for (const entry of [islands.Direct, islands.Lazy]) {
      const source = await readFile(path.join(root, ".resux", "client", entry.replace(/^\/__resux\//, "")), "utf8");
      expect(source).not.toContain(MARKER);
      expect(source).toContain(chunkName);
    }
  }, 180_000);
});
