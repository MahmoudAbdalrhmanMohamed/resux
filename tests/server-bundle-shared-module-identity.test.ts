import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildFixtureApp, readAllFiles } from "./helpers/fixture-app.js";

// A page and an island that import the same project module must share one instance while the server renders, or the
// two renders disagree about state the module holds: a store filled by the page is empty inside the island, a registry
// registered during one render is missing in the other, and the island's server markup then differs from what the
// client resumes with. The compiler writes a page component's project imports as copies under
// .resux/server/imported/ so a non-bundled server can import them from Node; an island's component is compiled from
// source, so in a bundled server build the copy and the source are two module records for one file.

const MARKER = `__resux_shared_ssr_probe_${Math.random().toString(36).slice(2, 8)}`;

const appFiles = (): Record<string, string> => ({
  "shared/counter.ts": `const g = globalThis as unknown as Record<string, number>;
g["${MARKER}"] = (g["${MARKER}"] ?? 0) + 1;
export const evaluations = () => g["${MARKER}"] ?? 0;
export const state: { depth: number } = { depth: 0 };\n`,
  // Two islands and two pages, so the boundary is pinned from both sides and not only page-to-island.
  "islands/vue/Anchor.vue": `<script setup lang="ts">
import { evaluations, state } from "../../shared/counter";
</script>

<template><p class="anchor">{{ evaluations() }}:{{ state.depth }}</p></template>
`,
  "islands/vue/Gauge.vue": `<script setup lang="ts">
import { evaluations, state } from "../../shared/counter";
</script>

<template><p class="gauge">{{ evaluations() }}:{{ state.depth }}</p></template>
`,
  "pages/index.vue": `<script setup lang="ts">
import { evaluations, state } from "../shared/counter";
state.depth = 420;
</script>

<template><main><p class="page">{{ evaluations() }}:{{ state.depth }}</p><VueIsland name="Anchor" /><VueIsland name="Gauge" /></main></template>
`,
  "pages/deep.vue": `<script setup lang="ts">
import { evaluations, state } from "../shared/counter";
state.depth = 420;
</script>

<template><main><p class="page">{{ evaluations() }}:{{ state.depth }}</p><VueIsland name="Anchor" /><VueIsland name="Gauge" /></main></template>
`,
});

const buildApp = (): Promise<string> => buildFixtureApp("resux-ssr-shared", appFiles());

describe("a project module shared by pages and islands in the server bundle", () => {
  it("is emitted once, so one process holds one instance", async () => {
    const root = await buildApp();
    const bundleDir = path.join(root, ".resux", "server-bundle");
    const carriers: string[] = [];
    for (const file of await readAllFiles(bundleDir)) {
      if ((await readFile(file, "utf8")).includes(MARKER)) carriers.push(path.relative(bundleDir, file));
    }
    // A second copy is a second evaluation, whatever the imports look like.
    expect(carriers).toHaveLength(1);
  }, 180_000);

  it("gives an island renderer the state the page render wrote", async () => {
    const root = await buildApp();
    const bundleDir = path.join(root, ".resux", "server-bundle");
    const chunks = await readAllFiles(path.join(bundleDir, "chunks"));
    const anchorFile = chunks.find((file) => path.basename(file).startsWith("Anchor-"));
    expect(anchorFile).toBeTruthy();
    // The bundled entry first, as a request does: it loads the page components, which import the shared module.
    await import(`${pathToFileURL(path.join(bundleDir, "index.mjs")).href}?t=${Date.now()}`);
    const render = (await import(`${pathToFileURL(anchorFile as string).href}?t=${Date.now()}`)).default;
    const html = await render({});
    // The page's import of the module and the island's render are one evaluation: the module counts itself, so a
    // second copy would print 2. That is the whole property - the island's server render shares the page's instance.
    expect(html).toContain("1:");
    expect(html).not.toContain("2:");
  }, 180_000);
});

// The copy is not going away, and nothing else about the bundle moves: a non-bundled server still imports the copy
// from Node, and the bundled server still leaves the framework's own subpaths external, which is what makes the
// artifact relocatable.
describe("the paths this fix does not change", () => {
  it("still writes the copy a non-bundled server imports, and still externalises the framework subpaths", async () => {
    const root = await buildApp();
    const copy = path.join(root, ".resux", "server", "imported", "shared", "counter.mjs");
    const copySource = await readFile(copy, "utf8");
    expect(copySource).toContain(MARKER);

    const pageModule = (await readAllFiles(path.join(root, ".resux", "server"))).find((file) => path.basename(file) === "m0.mjs");
    expect(pageModule).toBeTruthy();
    // The page's module, which a non-bundled server imports as it is, still names the copy.
    expect(await readFile(pageModule as string, "utf8")).toContain("./imported/shared/counter.mjs");

    const chunks = await readAllFiles(path.join(root, ".resux", "server-bundle", "chunks"));
    const anchor = chunks.find((file) => path.basename(file).startsWith("Anchor-"));
    expect(anchor).toBeTruthy();
    const anchorSource = await readFile(anchor as string, "utf8");
    expect(anchorSource).toContain('from"resuxjs/vue-runtime"');
    expect(anchorSource).toContain('from"resuxjs/vue-server-renderer"');
  }, 180_000);
});
