import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixtureApp, buildFixtureAppIn, readAllFiles } from "./helpers/fixture-app.js";

// A page and an island that import the same project module must share one instance while the server renders, or the
// two renders disagree about state the module holds: a store filled by the page is empty inside the island, a registry
// registered during one render is missing in the other, and the island's server markup then differs from what the
// client resumes with. The compiler writes a page component's project imports as copies under
// .resux/server/imported/ so a non-bundled server can import them from Node; an island's component is compiled from
// source, so in a bundled server build the copy and the source are two module records for one file.

const MARKER = `__resux_shared_ssr_probe_${Math.random().toString(36).slice(2, 8)}`;

// The marker is a parameter because a global counter keyed by one marker would count every build in the process, and a
// test that loads its own bundle would then start above one for a reason that has nothing to do with module identity.
const appFiles = (marker: string = MARKER): Record<string, string> => ({
  "shared/counter.ts": `const g = globalThis as unknown as Record<string, number>;
g["${marker}"] = (g["${marker}"] ?? 0) + 1;
export const evaluations = () => g["${marker}"] ?? 0;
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

const RENDER_HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "render-island-in-node.mjs");

/**
 * The island's server render, produced the way the server produces it: a plain Node process imports the bundled entry and
 * calls the renderer off the manifest. Done here rather than in the test's own process because the test runner is not the
 * server: it resolves a file under a second module URL when the app root has two spellings, which is a property of the
 * runner. The renderer still has to see the page's module instance, so a second copy of the module still prints 2.
 */
const renderIsland = (bundleDir: string, islandName: string): string =>
  execFileSync(process.execPath, [RENDER_HELPER, bundleDir, islandName], { encoding: "utf8", cwd: bundleDir });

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
    // Loaded the way a request loads it: the bundled entry once, then the renderer off the manifest it exports, which is
    // what the server does - `importManifest` imports the entry and `renderVueIslandOnServer` calls
    // `context.vueIslandRenderers[name]`. In the bundle that export is a relative `import("./chunks/Anchor-....mjs")`,
    // so the entry's own module URL is the base.
    const html = renderIsland(bundleDir, "Anchor");
    // The page's import of the module and the island's render are one evaluation: the module counts itself, so a
    // second copy would print 2. That is the whole property - the island's server render shares the page's instance.
    expect(html).toContain("1:");
    expect(html).not.toContain("2:");
  }, 180_000);

  it("holds when the build directory is deeper than one segment", async () => {
    // `buildDir` is free-form in resux.config.*, so the output directory is not necessarily a direct child of the app
    // root. An answer rebuilt as "one level up from the output directory" is wrong at any other depth, and a page that
    // imports a project module then fails to load it.
    const marker = `__resux_shared_ssr_nested_${Math.random().toString(36).slice(2, 8)}`;
    const root = path.join(os.tmpdir(), `resux-ssr-nested-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await buildFixtureAppIn(root, appFiles(marker), "export default defineResuxConfig({})", path.join(root, "dist", "out"));
    const bundleDir = path.join(root, "dist", "out", "server-bundle");
    const carriers: string[] = [];
    for (const file of await readAllFiles(bundleDir)) {
      if ((await readFile(file, "utf8")).includes(marker)) carriers.push(path.relative(bundleDir, file));
    }
    expect(carriers).toHaveLength(1);
    const html = renderIsland(bundleDir, "Anchor");
    expect(html).toContain("1:");
    expect(html).not.toContain("2:");
  }, 180_000);

  it("holds when the app root is reached through a symlink", async () => {
    // The shape macOS puts every fixture app in: TMPDIR is under /var, a symlink to /private/var, so the root the build
    // is handed and the root the bundler resolves are two spellings of one directory. A copy keyed by the spelling the
    // build was handed misses the source the bundler asks about, and the module is emitted twice.
    const marker = `__resux_shared_ssr_symlink_${Math.random().toString(36).slice(2, 8)}`;
    const real = await mkdtemp(path.join(os.tmpdir(), "resux-ssr-symlink-"));
    const link = `${real}-link`;
    await symlink(real, link, "dir");
    // Loudly, because a platform that cannot create the link would otherwise leave this test building an ordinary app and
    // asserting a property it never set up. Windows creates it with Developer Mode; a copy or junction still reports as a
    // link here, which is enough: what the case needs is a root reached by a name that is not the directory's own.
    expect((await lstat(link)).isSymbolicLink(), `the fixture root must be reached through a link: ${link}`).toBe(true);
    const root = await buildFixtureAppIn(link, appFiles(marker));
    const bundleDir = path.join(root, ".resux", "server-bundle");
    const carriers: string[] = [];
    for (const file of await readAllFiles(bundleDir)) {
      if ((await readFile(file, "utf8")).includes(marker)) carriers.push(path.relative(bundleDir, file));
    }
    // The count alone cannot say which two files, and the answer to a Windows-only failure is in the paths: two copies of
    // one module, or one module under two spellings of one path, are different defects. Print both, and the root in the
    // spelling the build was handed and in the spelling the platform resolves it to.
    if (carriers.length !== 1) {
      // Built only when it is needed: a realpath that throws here must not replace the carrier count with an ENOENT on a
      // run that would otherwise pass.
      const spellings = [
        `tmpdir: ${os.tmpdir()}`,
        `app root as given: ${root}`,
        `app root as resolved: ${await realpath(root)}`,
        `link as given: ${link}`,
        `link as resolved: ${await realpath(link)}`,
        `link target as resolved: ${await realpath(real)}`,
      ].join("\n");
      expect(
        carriers,
        `the bundle should hold one copy of this module. It holds ${carriers.length}:\n${carriers.join("\n") || "(none)"}\n${spellings}`,
      ).toHaveLength(1);
    }
    const html = renderIsland(bundleDir, "Anchor");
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
