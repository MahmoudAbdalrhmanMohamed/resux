import { describe, expect, it } from "vitest";
import { buildProject, collectIslandCssClosure, findUnreferencedCssAssets } from "resuxjs/compiler";
import { renderDocument, type RenderResult } from "resuxjs/runtime";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// An island's scoped styles belong to the island's own module, so they are not in the page's CSS and the island's
// client module never imports them. Unless the build records them and the page emits them, a styled island renders
// unstyled until something else happens to load that file.
async function buildStyledIslandApp() {
  const root = path.join(os.tmpdir(), `resux-island-css-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(
    path.join(root, "islands", "vue", "Styled.vue"),
    `<script setup lang="ts">
const label = "island"
</script>

<template>
  <p class="island-label">{{ label }}</p>
</template>

<style scoped>
.island-label { color: rgb(1, 2, 3); }
</style>
`,
  );
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Styled" /></main></template>`);
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  await buildProject(root);
  const manifest = await import(
    `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
  );
  return { root, manifest };
}

describe("Vue island scoped CSS delivery", () => {
  it("records the island's own stylesheet in the manifest", async () => {
    const { manifest } = await buildStyledIslandApp();
    const css = ((manifest.vueIslandCss ?? {}) as Record<string, string[]>).Styled ?? [];

    expect((manifest.vueIslands ?? {}).Styled).toBeTruthy();
    expect(css.length).toBeGreaterThan(0);
    expect(css.every((file) => typeof file === "string" && file.endsWith(".css"))).toBe(true);
  }, 180_000);
});

describe("island stylesheet in the page head", () => {
  const islandPage = (names: string[]): RenderResult => ({
    html: names
      .map((name) => `<div data-rx-vue-island="${name}" data-rx-vue-trigger="immediate" data-rx-vue-props="{}"></div>`)
      .join(""),
    head: {},
    payload: { route: { path: "/", params: {}, query: {} }, scopes: {}, modules: {} },
  } as unknown as RenderResult);

  const css = {
    Styled: ["/__resux/assets/Styled-a1.css"],
    Other: ["/__resux/assets/Other-b2.css", "/__resux/assets/Other-c3.css"],
  };

  it("links the stylesheet of every island the page renders, in the head, once per file", () => {
    const html = renderDocument(islandPage(["Styled", "Styled"]), "Page", { vueIslandCss: css });

    expect(html).toContain('<link rel="stylesheet" href="/__resux/assets/Styled-a1.css">');
    // Once as the head link. The same href also rides in the payload's island CSS map, which is not a second link.
    expect(html.split('href="/__resux/assets/Styled-a1.css"').length - 1).toBe(1);
    expect(html.indexOf("/__resux/assets/Styled-a1.css")).toBeLessThan(html.indexOf("</head>"));
  });

  it("links every file an island imports", () => {
    const html = renderDocument(islandPage(["Other"]), "Page", { vueIslandCss: css });

    expect(html).toContain("/__resux/assets/Other-b2.css");
    expect(html).toContain("/__resux/assets/Other-c3.css");
    expect(html).not.toContain("Styled-a1.css");
  });

  it("links nothing for an island the page does not render", () => {
    const html = renderDocument(islandPage([]), "Page", { vueIslandCss: css });

    expect(html).not.toContain("Styled-a1.css");
    expect(html).not.toContain("Other-b2.css");
  });
});

describe("the orphan-stylesheet guard", () => {
  it("counts a stylesheet named by a chunk's own code as referenced", () => {
    // `import printUrl from "./print.css?url"` emits the asset on purpose and never lists it in importedCss.
    expect(findUnreferencedCssAssets(["assets/print-BMh5Hx-.css"], [], "const u = './print-BMh5Hx-.css';")).toEqual([]);
  });

  it("still reports a stylesheet nothing names", () => {
    expect(
      findUnreferencedCssAssets(["assets/orphan-a1.css", "assets/ok-b2.css"], ["assets/ok-b2.css"], "const x = 1;"),
    ).toEqual(["assets/orphan-a1.css"]);
  });

  it("records the CSS of a component two islands share for both of them", async () => {
    // Vite splits the style of a component two islands share into one chunk, and only that shared chunk lists the CSS.
    // An island entry that records just its own chunk's imported CSS therefore misses it, the page links nothing, and
    // the component hydrates with its scope attribute and none of its rules. The entry has to be the CSS closure.
    const root = path.join(os.tmpdir(), `resux-island-closure-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "islands", "vue"), { recursive: true });
    await mkdir(path.join(root, "components"), { recursive: true });
    await writeFile(
      path.join(root, "components", "SharedBadge.vue"),
      `<template><span class="badge">badge</span></template>

<style scoped>
.badge { padding: 4px 10px; border-radius: 999px; background: rgb(0, 170, 119); color: rgb(255, 255, 255); }
</style>
`,
    );
    await writeFile(
      path.join(root, "islands", "vue", "First.vue"),
      `<script setup lang="ts">
import SharedBadge from "../../components/SharedBadge.vue"
</script>

<template><SharedBadge /></template>

<style scoped>
.first { letter-spacing: 1px; }
</style>
`,
    );
    await writeFile(
      path.join(root, "islands", "vue", "Second.vue"),
      `<script setup lang="ts">
import SharedBadge from "../../components/SharedBadge.vue"
</script>

<template><SharedBadge /></template>
`,
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="First" /></main></template>`);
    await writeFile(path.join(root, "pages", "second.vue"), `<template><main><VueIsland name="Second" /></main></template>`);
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    await buildProject(root);
    const manifest = await import(
      `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
    );
    const islandCss = manifest.vueIslandCss as Record<string, string[]>;
    const first = islandCss.First ?? [];
    const second = islandCss.Second ?? [];
    const shared = second.filter((file: string) => first.includes(file));

    expect(second.length).toBeGreaterThan(0);
    expect(shared.length).toBeGreaterThan(0);
    // The island's own style block is recorded too, so First carries its own file plus the shared one.
    expect(first.length).toBeGreaterThan(shared.length);
    // The page that renders that island links the shared stylesheet, which is what the badge needed and did not get.
    const html = renderDocument(
      {
        html: '<main><div data-rx-vue-island="Second"></div></main>',
        payload: { route: { path: "/second", params: {}, query: {} }, scopes: {}, modules: {} },
        head: {},
      } as unknown as RenderResult,
      "island",
      { vueIslandCss: islandCss },
    );
    expect(html).toContain(`<link rel="stylesheet" href="${shared[0]}">`);
  }, 180_000);

  it("includes the CSS of a chunk the island imports, not just its own chunk's", () => {
    // Tonight's failure, at the level it happened: the badge's scoped style landed in a chunk the island imports rather
    // than in the island's own chunk, so an island entry built from its own chunk alone named no stylesheet for it.
    const chunkCss = new Map<string, string[]>([
      ["vue-islands/Second-abc.js", []],
      ["shared/SharedBadge-def.js", ["SharedBadge-DCpBAGQN.css"]],
      ["vue-islands/First-xyz.js", ["First-111.css"]],
    ]);
    const chunkImports = new Map<string, string[]>([
      ["vue-islands/Second-abc.js", ["shared/SharedBadge-def.js"]],
      ["vue-islands/First-xyz.js", ["shared/SharedBadge-def.js"]],
      ["shared/SharedBadge-def.js", []],
    ]);

    expect(collectIslandCssClosure("vue-islands/Second-abc.js", chunkCss, chunkImports)).toEqual([
      "SharedBadge-DCpBAGQN.css",
    ]);
    expect(collectIslandCssClosure("vue-islands/First-xyz.js", chunkCss, chunkImports)).toEqual([
      "First-111.css",
      "SharedBadge-DCpBAGQN.css",
    ]);
  });

  it("builds an app whose island imports a stylesheet as a URL", async () => {
    const root = path.join(os.tmpdir(), `resux-island-url-css-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "islands", "vue"), { recursive: true });
    await mkdir(path.join(root, "assets"), { recursive: true });
    await writeFile(path.join(root, "assets", "print.css"), ".print { color: rgb(9, 9, 9); }\n");
    await writeFile(
      path.join(root, "islands", "vue", "PrintIsland.vue"),
      `<script setup lang="ts">
import printUrl from "../../assets/print.css?url"
</script>

<template>
  <a class="print" :href="printUrl">print</a>
</template>
`,
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="PrintIsland" /></main></template>`);
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);

    await expect(buildProject(root)).resolves.toBeTruthy();
  }, 180_000);
});
