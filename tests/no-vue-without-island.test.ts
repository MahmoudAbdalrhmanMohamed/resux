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
//
// Three legs, because no single signal covers every shape Vue can arrive in: the build manifest names a package the
// compiler saw a client entry import; chunk-name identity catches a Vue module split into its own chunk; the content
// markers catch whatever survived minification. Each comment below says what that leg cannot see.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

// Tokens that appear in Vue's runtime and nowhere in Resux's own client code. Matched on the token rather than on a
// quoted literal: Symbol.for("v-fgt") is emitted with whichever quote character the bundler picks, so a marker that
// carried the quotes could be evaded by a change of style - measured, an injected Symbol.for("v-fgt") stayed green when
// the bundle wrote it in backticks. Vue-compatible names Resux defines itself are deliberately absent: __v_isRef,
// __v_isReactive, __v_raw, h and renderSlot are in Resux's own client runtime, so they would report every page.
const VUE_RUNTIME_MARKERS = [
  "v-fgt",
  "v-txt",
  "v-cmt",
  "__vue_app__",
  "__vueParentComponent",
  "__vccOpts",
  "onVnodeMounted",
];

// Names Vue's reactivity package exports. A module that imports only `ref` pulls this package and none of the runtime
// markers above - it has no app, instance or vnode code - and these names survive minification because they are exports.
// ReactiveEffect is the one to watch: it is a local binding in Resux's own src/runtime/index.ts, reactivity.ts and
// client-source/part-03.ts, renamed away by the minifier, so it is absent from a plain build today - but if Resux ever
// exports it, this marker would report every page. Check that before adding it to the list again.
const VUE_REACTIVITY_MARKERS = [
  "ReactiveEffect",
  "TrackOpTypes",
  "TriggerOpTypes",
  "EffectFlags",
  "proxyRefs",
];

// Vite names a shared chunk after the module it was split from, so a chunk called reactivity.esm-bundler-<hash>.mjs is
// Vue's reactivity by identity rather than by anything in its contents.
const VUE_CHUNK_NAME = /(vue\.runtime|vue|reactivity|runtime-core|runtime-dom|shared|server-renderer)\.esm-bundler[-.]/;

function vueMarkersIn(source: string): string[] {
  return [...VUE_RUNTIME_MARKERS, ...VUE_REACTIVITY_MARKERS].filter((marker) => source.includes(marker));
}

/**
 * The build's own record of the packages the compiler saw imported by client entries. It is the third leg: it names the
 * package even when the bundler inlined it into a chunk with no Vue name and no surviving marker. It only lists imports
 * the compiler saw in a client entry, so a Vue import reached through a dependency's dependency may not appear here -
 * which is why the chunk-name identity and the content markers stay.
 */
function vuePackagesIn(packages: Array<{ name?: string; specifiers?: string[] }>): string[] {
  return packages
    .filter((entry) => {
      const names = [entry.name ?? "", ...(entry.specifiers ?? [])];
      return names.some((name) => name === "vue" || name.startsWith("vue/") || name.startsWith("@vue/"));
    })
    .map((entry) => `${entry.name ?? "?"} (${(entry.specifiers ?? []).join(", ")})`);
}

async function buildManifestPackages(outDir: string): Promise<Array<{ name?: string; specifiers?: string[] }>> {
  const raw = await readFile(path.join(outDir, "manifest", "build-manifest.json"), "utf8");
  return (JSON.parse(raw) as { packages?: Array<{ name?: string; specifiers?: string[] }> }).packages ?? [];
}

/**
 * Identity rather than content: a module whose name is one of Vue's own, or one that imports a Vue entry. This is what
 * catches a Vue module split into its own chunk, and it does not depend on which identifiers the minifier left behind.
 */
function vueIdentityIn(files: Map<string, string>): string[] {
  const found: string[] = [];
  for (const [file, source] of files) {
    const name = path.basename(file);
    if (VUE_CHUNK_NAME.test(name)) {
      found.push(`${name}: a chunk named after one of Vue's own modules`);
    }
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const specifier = match[1];
      const resolvesToVue = specifier === "vue"
        || specifier.startsWith("vue/")
        || specifier.startsWith("@vue/")
        || /node_modules[\\/](vue|@vue)[\\/]/.test(specifier);
      if (resolvesToVue) {
        found.push(`${name}: imports ${specifier}`);
      }
    }
  }
  return found;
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
  it("matches a marker whatever quote character the bundler chose", () => {
    // The evasion that made the first version of this file green while Vue was present: Symbol.for("v-fgt") written with
    // backticks. The marker is the token, so the quote style cannot matter.
    for (const quote of ['"', "'", "`"]) {
      expect(vueMarkersIn(`Symbol.for(${quote}v-fgt${quote})`), `v-fgt in ${quote} quotes`).toContain("v-fgt");
    }
  });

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
    // Identity as well as content: no module the page loads is one of Vue's own, and none imports a Vue entry. This is
    // the half that does not depend on which identifiers survived minification.
    expect(vueIdentityIn(plainGraph), "Vue modules in the module graph a page without an island loads").toEqual([]);
    // And the build's own record: no package the compiler saw imported by a client entry is Vue's.
    expect(vuePackagesIn(await buildManifestPackages(path.join(root, ".resux"))), "Vue packages in the build manifest").toEqual([]);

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
    expect(vuePackagesIn(await buildManifestPackages(path.join(root, ".resux"))), "Vue packages in the build manifest").toEqual([]);
  }, 240_000);

  it("finds Vue when a page's client code pulls in only its reactivity", async () => {
    // The case the runtime markers cannot see on their own: a module that imports only `ref` pulls Vue's reactivity
    // package, which carries no app, instance or vnode code, and the Fragment symbol is the only runtime marker it might
    // hold. If a build like this were not detected, the plain-page assertion above would be blind to it.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-vue-reactivity-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "plugins"), { recursive: true });
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "vue-reactivity", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), RESUMABLE_PAGE);
    // Imported by its package name rather than through the `vue` alias, which client builds point at Resux's own entry:
    // this is the deliberate act that puts Vue's reactivity in a page's bundle.
    await writeFile(
      path.join(root, "plugins", "reactivity.client.ts"),
      'import { ref } from "@vue/reactivity";\nexport default () => { const n = ref(0); void n; };\n',
    );
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    await symlink(path.join(REPO_ROOT, "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
    await symlink(path.join(REPO_ROOT, "node_modules", "@vue"), path.join(root, "node_modules", "@vue"), "dir");
    await buildProject(root);

    const clientDir = path.join(root, ".resux", "client");
    const files = (await readdir(clientDir, { recursive: true }))
      .filter((entry) => typeof entry === "string" && entry.endsWith(".mjs"))
      .map((entry) => path.join(clientDir, entry as string));
    const sources = new Map<string, string>();
    for (const file of files) sources.set(file, await readFile(file, "utf8"));

    const byIdentity = vueIdentityIn(sources);
    expect(byIdentity.some((line) => line.includes("reactivity.esm-bundler")), `identity found Vue's reactivity: ${JSON.stringify(byIdentity)}`).toBe(true);

    // And through the same reader the plain-page assertion uses: the page's own module graph, not a scan of the output.
    // Why this is asserted over the whole client output rather than over the page's module graph: a client plugin is not
    // named by the document - the runtime loads it from its own registry - so the page-graph reader cannot see a plugin's
    // module at all. The output-level case is what covers plugins, and the graph-level assertion above covers everything
    // a page names for itself.
    const byMarker = [...sources.values()].flatMap((source) => vueMarkersIn(source));
    expect(byMarker.length, "the reactivity package carries reactivity markers as a backstop").toBeGreaterThan(0);

    // The leg that needs no ids and no surviving identifiers: the build records the package it saw a client entry import.
    const byPackage = vuePackagesIn(await buildManifestPackages(path.join(root, ".resux")));
    expect(byPackage, "the build manifest names the Vue package the client entry imported").not.toEqual([]);
    expect(byPackage.join(" ")).toContain("@vue/reactivity");
  }, 240_000);
});
