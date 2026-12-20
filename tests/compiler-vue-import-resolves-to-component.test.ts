import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

// A .vue file imported from a script names a component the compiler has already produced a module for. Before this,
// the import was rewritten to a file:// URL, which Node refuses at request time with ERR_UNKNOWN_FILE_EXTENSION, so
// the build stayed green and the page died. The renders below run in a plain `node` child process on purpose: this
// test process resolves .vue through Vite, which would hide exactly the failure these tests exist to catch.
const run = promisify(execFile);
const repoRoot = path.resolve(import.meta.dirname, "..");

// The temp root is canonicalised before anything is built in it. On Windows `os.tmpdir()` answers with the 8.3 short
// form (`RUNNER~1`), while the Vite root and the ids it resolves are long-form, so @vitejs/plugin-vue refuses to load a
// `.vue` file whose id is the short form: "Denied ID ...". Same directory, two spellings - realpath makes them one.
async function tempRoot(prefix: string): Promise<string> {
  return path.join(await realpath(os.tmpdir()), `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

async function buildSharedComponentApp() {
  const root = await tempRoot("resux-vue-import");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "components"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "vue-import", type: "module" }));
  // The fixture lives outside the repo, so it needs the packages a real app would have installed: the framework
  // itself (by its package name) and Vue.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  for (const entry of await readdir(path.join(repoRoot, "node_modules"), { withFileTypes: true })) {
    if (entry.name === ".bin") continue;
    await symlink(path.join(repoRoot, "node_modules", entry.name), path.join(root, "node_modules", entry.name), "junction").catch(() => undefined);
  }
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "junction");

  await writeFile(
    path.join(root, "components", "Inner.vue"),
    `<template><i class="inner-label">inner-component</i></template>`,
  );
  await writeFile(
    path.join(root, "components", "Outer.vue"),
    `<script setup>
import Inner from "./Inner.vue";
</script>

<template><div class="outer-shell"><Inner /></div></template>`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup>
import Outer from "../components/Outer.vue";
</script>

<template><main><Outer /></main></template>`,
  );
  await writeFile(
    path.join(root, "islands", "vue", "Badge.vue"),
    `<script setup>
import Inner from "../../components/Inner.vue";
</script>

<template><b class="badge-shell"><Inner /></b></template>`,
  );
  await writeFile(
    path.join(root, "pages", "island.vue"),
    `<template><main><VueIsland name="Badge" /></main></template>`,
  );
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);

  await buildProject(root);
  return root;
}

async function serverModuleSources(root: string): Promise<{ file: string; source: string }[]> {
  const out: { file: string; source: string }[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith(".mjs")) out.push({ file: full, source: await readFile(full, "utf8") });
    }
  };
  await walk(path.join(root, ".resux", "server"));
  return out;
}

// Runs in the fixture root so `resuxjs` and `vue` resolve the way they do for a real app.
async function renderInNode(root: string, script: string): Promise<string> {
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], { cwd: root });
  return stdout;
}

const RENDER_PAGE = `
const manifest = await import("./.resux/server/manifest.mjs");
const { renderApp } = await import("resuxjs/runtime");
const page = manifest.routes.find((route) => route.path === "/").component;
const result = await renderApp({
  app: manifest.app,
  page,
  route: { path: "/", params: {}, query: {} },
  components: manifest.components,
  layouts: manifest.layouts,
  modules: manifest.modules,
  vueIslands: manifest.vueIslands,
  vueIslandRenderers: manifest.vueIslandRenderers,
  runtimeConfig: manifest.runtimeConfig,
  appHead: manifest.appHead,
});
process.stdout.write(result.html);
`;

describe("a .vue file imported dynamically", () => {
  it("fails the build with a message about the import, not about the bundler", async () => {
    const root = await tempRoot("resux-vue-dynamic");
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "components"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "vue-dynamic", type: "module" }));
    await writeFile(path.join(root, "components", "Inner.vue"), `<template><i>inner-component</i></template>`);
    await writeFile(
      path.join(root, "pages", "index.vue"),
      `<script setup>
const load = () => import("../components/Inner.vue");
</script>

<template><main><button @click="load">load</button></main></template>`,
    );
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);

    const error = await buildProject(root).then(
      () => undefined,
      (reason: Error) => reason,
    );

    expect(error?.message).toContain("../components/Inner.vue");
    expect(error?.message).toContain("has to be imported statically");
  }, 180_000);
});

describe("a relative .vue import resolves to the compiled component module", () => {
  it("leaves no file:// or .vue specifier in any server module", async () => {
    const root = await buildSharedComponentApp();
    // server/vue-islands holds the island entry, which imports the island's own .vue source for the bundled server
    // build to compile. Every other server module must name a compiled module instead.
    const offenders = (await serverModuleSources(root))
      .filter(({ file }) => !file.includes(`${path.sep}vue-islands${path.sep}`))
      .filter(({ source }) => /from\s+"(file:\/\/[^"]*\.vue|[^"]*\.vue)"/.test(source));

    expect(offenders.map(({ file }) => path.basename(file))).toEqual([]);
  }, 180_000);

  it("renders a page that imports a component which imports another component", async () => {
    const root = await buildSharedComponentApp();
    const html = await renderInNode(root, RENDER_PAGE);

    expect(html).toContain("outer-shell");
    expect(html).toContain("inner-component");
  }, 180_000);

  it("renders an island that imports a shared component", async () => {
    // The island's server module imports the island's own .vue file, which the bundled server build compiles and plain
    // node cannot load, so this renders the island's module graph through the test pipeline rather than claiming node
    // can load it. The specifier test above is what fails if the mapping is removed.
    const root = await buildSharedComponentApp();
    const manifest = await import(
      `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
    );
    const entry = manifest.vueIslandRenderers.Badge as
      | ((props: Record<string, unknown>) => Promise<string>)
      | { render: (props: Record<string, unknown>) => Promise<string> };
    const render = typeof entry === "function" ? entry : entry.render;
    const html = await render({});

    expect(html).toContain("badge-shell");
    expect(html).toContain("inner-component");
  }, 180_000);
});
