import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { renderAppAsync, renderDocument } from "resuxjs/runtime";

// The framework's central claim is that a server-rendered page ships no Vue unless the page has an island. What stood
// behind it was a docs-wording test (tests/docs-client-work-claim.test.ts), the island server-bundle relocation test
// and the byte sizes: none of them fails if a plain page starts pulling the Vue runtime into its client bundle
// tomorrow. This one fails, because it reads the module graph the page's own document loads and looks for Vue in it.
//
// The plain page here is resumable - it has a click handler - so its document really does load client JavaScript, the
// resumable runtime. The assertion is therefore not "the page loads nothing", which an empty build directory would
// satisfy: it is "everything this page loads, followed through its imports, carries no Vue".

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

// Property keys Vue's runtime defines on objects and functions it creates. A minifier renames local bindings but not
// these: isRef, isReactive, isReadonly and markRaw all read them, so any bundle that carries the Vue runtime carries
// at least one. The island case below proves the list finds Vue in this build's own output before the plain page's
// absence is allowed to mean anything.
// The names are Vue's own, not Vue-compatible ones Resux also defines: Resux's reactivity uses __v_isRef,
// __v_isReactive and __v_raw too, and its client runtime defines h and renderSlot, so none of those can tell the two
// apart. A vnode type symbol, the app/instance markers and the component-options flag belong to Vue's runtime alone.
const VUE_RUNTIME_MARKERS = [
  'Symbol.for("v-fgt")',
  "__vue_app__",
  "__vueParentComponent",
  "__vccOpts",
  "onVnodeMounted",
];

function vueMarkersIn(source: string): string[] {
  return VUE_RUNTIME_MARKERS.filter((marker) => source.includes(marker));
}

const PLAIN_PAGE = `<script setup lang="ts">
import { ref } from "vue";
</script>
<template><main><p class="plain">plain</p></main></template>
`;

// Written as a plain SFC with a native event handler: resumable, no island, no Vue.
const RESUMABLE_PAGE = `<script setup lang="ts">
const clicks = 0;
function onClick() {}
</script>
<template>
  <main>
    <button class="resumable" @click="onClick">Press</button>
  </main>
</template>
`;

// client-only, so the island is not compiled for the server: the temp app has no Vue plugin to compile an island's
// .vue for that side, and whether the island renders on the server or in the browser, the browser fetches the same
// island entry and the Vue runtime behind it - which is what this file is about.
const ISLAND_PAGE = `<template>
  <main>
    <VueIsland name="Counter" client-only />
  </main>
</template>
`;

const COUNTER_ISLAND = `<script setup lang="ts">
import { ref } from "vue";
const count = ref(0);
</script>
<template>
  <button class="counter" @click="count++">Clicked {{ count }}</button>
</template>
`;

async function buildMixedApp(): Promise<{ root: string; clientDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-no-vue-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "no-vue", private: true, type: "module" }));
  // The island's server chunk imports vue as a bare specifier, so the app carries the two packages an installed app
  // has beside the framework.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.join(REPO_ROOT, "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "@vue"), path.join(root, "node_modules", "@vue"), "dir");
  await writeFile(path.join(root, "pages", "index.vue"), RESUMABLE_PAGE);
  await writeFile(path.join(root, "pages", "plain.vue"), PLAIN_PAGE);
  await writeFile(path.join(root, "pages", "island.vue"), ISLAND_PAGE);
  await writeFile(path.join(root, "islands", "vue", "Counter.vue"), COUNTER_ISLAND);
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  await buildProject(root);
  return { root, clientDir: path.join(root, ".resux", "client") };
}

/**
 * The `/__resux/...` modules this page will actually fetch, read from the two JSON blocks the server writes and from
 * the markup. The bootstrap block names the runtime it imports on the first interaction; the payload's `scopes` name
 * the handler module of each scope this page renders; an island element names the island whose entry module is fetched
 * when its trigger fires. Everything else the payload carries - the modules of other pages, the entry of an island this
 * page does not render - is data the page never requests, so it is not counted here.
 */
function clientUrlsIn(document: string): string[] {
  const urls = new Set<string>();
  const block = (id: string): Record<string, any> | null => {
    const match = document.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`));
    if (!match) return null;
    try {
      return JSON.parse(match[1]);
    } catch {
      throw new Error(`the ${id} block is not JSON`);
    }
  };
  const boot = block("__rxb");
  if (typeof boot?.r === "string") urls.add(boot.r);
  const payload = block("__rx_payload");
  if (payload) {
    for (const scope of Object.values(payload.scopes ?? {}) as Array<{ moduleId?: string }>) {
      const url = scope.moduleId ? payload.modules?.[scope.moduleId] : undefined;
      if (typeof url === "string") urls.add(url);
    }
    for (const match of document.matchAll(/data-rx-vue-island="([^"]+)"/g)) {
      const url = payload.vueIslands?.[match[1]];
      if (typeof url === "string") urls.add(url);
    }
  }
  for (const match of document.matchAll(/<script[^>]*\bsrc="([^"]+\.mjs)"/g)) urls.add(match[1]);
  for (const match of document.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+\.mjs)"/g)) urls.add(match[1]);
  return [...urls].sort();
}

/** A `/__resux/x/y.mjs` URL is the file `.resux/client/x/y.mjs`, and its imports are relative to it. */
function fileForUrl(clientDir: string, url: string): string {
  return path.join(clientDir, url.replace(/^\/__resux\//, ""));
}

/** The module graph one page loads: the files its document names, then their imports, transitively. */
async function moduleGraph(clientDir: string, urls: string[]): Promise<Map<string, string>> {
  const seen = new Map<string, string>();
  const queue = urls.map((url) => fileForUrl(clientDir, url));
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    let source: string;
    try {
      source = await readFile(file, "utf8");
    } catch {
      throw new Error(`the page's document names ${file}, which the build did not write`);
    }
    seen.set(file, source);
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+\.mjs)["']/g)) {
      queue.push(path.resolve(path.dirname(file), match[1]));
    }
  }
  return seen;
}

async function renderPage(root: string, routePath: string): Promise<string> {
  const manifest = await import(
    `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
  );
  const matched = manifest.matchRoute(routePath);
  expect(matched, `no route matched ${routePath}`).toBeTruthy();
  const result = await renderAppAsync({
    page: matched.route.component,
    components: manifest.components,
    layouts: manifest.layouts,
    modules: manifest.modules,
    vueIslands: manifest.vueIslands,
    vueIslandRenderers: manifest.vueIslandRenderers,
    runtimeConfig: manifest.runtimeConfig,
    appHead: manifest.appHead,
    route: { path: routePath, params: matched.params ?? {}, query: {}, fullPath: routePath },
  } as never);
  const doc = renderDocument(result as never, "Page", {
    runtimeClientSrc: manifest.runtimeClientSrc ?? undefined,
    vueIslandCss: manifest.vueIslandCss,
  } as never);
  return doc;
}

describe("a page with no island ships no Vue", () => {
  it("loads client JavaScript that carries none, while the island page loads Vue", async () => {
    const { root, clientDir } = await buildMixedApp();

    const plainDocument = await renderPage(root, "/");
    const plainUrls = clientUrlsIn(plainDocument);
    // Not vacuous: the resumable page does ship JavaScript. If this ever reads empty, the assertion below proves
    // nothing and this line fails first.
    expect(plainUrls.length, "the resumable page should name at least one client module").toBeGreaterThan(0);
    expect(plainDocument).not.toContain("data-rx-vue-island");

    const plainGraph = await moduleGraph(clientDir, plainUrls);
    const plainOffenders: string[] = [];
    for (const [file, source] of plainGraph) {
      const markers = vueMarkersIn(source);
      if (markers.length > 0) plainOffenders.push(`${path.basename(file)}: ${markers.join(", ")}`);
    }
    expect(plainOffenders, "Vue runtime markers in the module graph a page without an island loads").toEqual([]);

    // The control. Same build, same reader, an island page: Vue has to be found here, or the check above is blind and
    // would pass on a page that ships Vue under any name.
    const islandDocument = await renderPage(root, "/island");
    const islandGraph = await moduleGraph(clientDir, clientUrlsIn(islandDocument));
    const islandMarkers = [...islandGraph.values()].flatMap((source) => vueMarkersIn(source));
    expect(islandMarkers.length, "the island page's module graph should carry the Vue runtime").toBeGreaterThan(0);
  }, 240_000);

  it("emits no Vue into the client output of an app that has no islands at all", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-no-island-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "no-island", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), RESUMABLE_PAGE);
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    await buildProject(root);
    const clientDir = path.join(root, ".resux", "client");

    const files = (await readdir(clientDir, { recursive: true }))
      .filter((entry) => typeof entry === "string" && entry.endsWith(".mjs"))
      .map((entry) => path.join(clientDir, entry as string));
    expect(files.length, "the resumable runtime should still be built").toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const markers = vueMarkersIn(await readFile(file, "utf8"));
      if (markers.length > 0) offenders.push(`${path.relative(clientDir, file)}: ${markers.join(", ")}`);
    }
    expect(offenders, "Vue runtime markers in an app with no islands").toEqual([]);
  }, 240_000);
});
