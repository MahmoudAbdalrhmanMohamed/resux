import { describe, expect, it } from "vitest";
import { buildProject, findUnreferencedCssAssets } from "resuxjs/compiler";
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
