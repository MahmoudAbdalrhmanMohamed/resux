import { describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { defineComponent, renderAppAsync, type TemplateNode, type VueIslandRenderer } from "resuxjs/runtime";
import { findIslandBrowserGlobalReads, describeIslandBrowserGlobalReads } from "../src/compiler/islandBrowserGlobals.js";
import { ensureResuxServerBundle } from "../src/deploy/common.js";
import { cp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// A Vue island is rendered on the server and hydrated in the browser. The children of <VueIsland> stay fallback-only:
// they are kept beside the container, inert, and never reach the island's slot. An island marked client-only, with the
// interaction trigger, without a renderer, or whose render throws is served exactly as it was before server rendering.

function islandPage(attrs: Array<{ name: string; value: string; kind?: "static" | "dynamic" }>, children: TemplateNode[] = []) {
  return defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [],
    template: [{
      type: "element", tag: "VueIsland", events: [], children,
      attrs: [{ name: "name", kind: "static", value: "Widget" }, ...attrs.map((a) => ({ kind: "static" as const, ...a }))],
    }] as TemplateNode[],
    async script() { return {}; },
  });
}

const fallbackChild: TemplateNode[] = [{
  type: "element", tag: "p", attrs: [{ name: "class", kind: "static", value: "fallback" }], events: [],
  children: [{ type: "text", value: "fallback text" }],
}] as TemplateNode[];

async function render(page: ReturnType<typeof islandPage>, renderers?: Record<string, VueIslandRenderer>) {
  const result = await renderAppAsync({
    page,
    modules: { p1: "/p1.mjs" },
    vueIslands: { Widget: "/__resux/vue-islands/Widget.mjs" },
    ...(renderers ? { vueIslandRenderers: renderers } : {}),
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return result.html;
}

const widget: VueIslandRenderer = async (props) => `<div class="widget">${String(props.label ?? "")}</div>`;

describe("island server rendering", () => {
  it("puts the island's own markup in the container and marks it for hydration", async () => {
    const html = await render(islandPage([{ name: "props", kind: "dynamic", value: "{ label: 'Hello' }" }]), { Widget: widget });
    expect(html).toMatch(/<div[^>]*data-rx-vue-island="Widget"[^>]* data-rx-vue-ssr><div class="widget">Hello<\/div><\/div>/);
  });

  it("renders from the same props the browser parses out of the attribute", async () => {
    // The browser hydrates from JSON.parse of data-rx-vue-props, so a Date, Infinity, NaN or undefined must reach the
    // server's render as the value the browser will get, or the served markup and the hydrated markup differ.
    let received: Record<string, unknown> | undefined;
    const renderer: VueIslandRenderer = async (props) => {
      received = props;
      return `<div class="widget">${JSON.stringify(props)}</div>`;
    };
    const html = await render(
      islandPage([{ name: "props", kind: "dynamic", value: "{ when: new Date('2020-01-02T03:04:05Z'), big: Infinity, nan: NaN, missing: undefined, keep: 'x' }" }]),
      { Widget: renderer },
    );
    const attr = /data-rx-vue-props="([^"]*)"/.exec(html)?.[1] ?? "";
    const browser = JSON.parse(attr.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
    expect(received).toEqual(browser);
    expect(received?.when).toBe("2020-01-02T03:04:05.000Z");
    expect(received?.big).toBeNull();
    expect(received?.nan).toBeNull();
    expect(Object.keys(received ?? {})).toEqual(["when", "big", "nan", "keep"]);
  });

  it("evaluates the props expression once, so the attribute and the renderer cannot disagree", async () => {
    // A props expression that is not a constant would otherwise give the attribute one value and the renderer another.
    let received: Record<string, unknown> | undefined;
    const page = defineComponent({
      id: "p1", name: "Page", file: "Page.vue", handlers: [],
      template: [{
        type: "element", tag: "VueIsland", events: [], children: [],
        attrs: [
          { name: "name", kind: "static", value: "Widget" },
          { name: "props", kind: "dynamic", value: "next()" },
        ],
      }] as TemplateNode[],
      async script() {
        let n = 0;
        const next = () => ({ n: ++n });
        return { next };
      },
    });
    const html = await render(page, { Widget: async (props) => { received = props; return `<div class="widget"></div>`; } });
    const attr = /data-rx-vue-props="([^"]*)"/.exec(html)?.[1] ?? "";
    const browser = JSON.parse(attr.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"));
    expect(received).toEqual(browser);
    expect(received).toEqual({ n: 1 });
  });

  it("keeps the children fallback-only, inert and beside the container, never inside it", async () => {
    const html = await render(islandPage([], fallbackChild), { Widget: widget });
    const container = /<div[^>]*data-rx-vue-island[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(container).not.toContain("fallback");
    expect(html).toMatch(/<\/div><template data-rx-vue-fallback><p class="fallback">fallback text<\/p><\/template>/);
  });

  it("serves a client-only island byte for byte as an island without a renderer", async () => {
    const without = await render(islandPage([], fallbackChild));
    const clientOnly = await render(islandPage([{ name: "client-only", value: "" }], fallbackChild), { Widget: widget });
    expect(clientOnly).toBe(without);
    expect(clientOnly).not.toContain("data-rx-vue-ssr");
    expect(clientOnly).toContain('<p class="fallback">fallback text</p>');
  });

  it("does not treat client-only=\"false\" as client-only", async () => {
    const html = await render(islandPage([{ name: "client-only", value: "false" }]), { Widget: widget });
    expect(html).toContain("data-rx-vue-ssr");
  });

  it("leaves an interaction island alone: its children are the visible target before the island exists", async () => {
    const without = await render(islandPage([{ name: "trigger", value: "interaction" }], fallbackChild));
    const withRenderer = await render(islandPage([{ name: "trigger", value: "interaction" }], fallbackChild), { Widget: widget });
    expect(withRenderer).toBe(without);
  });

  it("serves the island client-only and warns when its server render throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const without = await render(islandPage([], fallbackChild));
      const html = await render(islandPage([], fallbackChild), { Widget: async () => { throw new Error("boom"); } });
      expect(html).toBe(without);
      expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(/Widget.*could not be rendered on the server.*boom.*client-only/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("island browser global guard", () => {
  const reads = (script: string) => findIslandBrowserGlobalReads(script).map((r) => r.name);

  it("flags a global read at the top of setup and in a computed getter", () => {
    expect(reads(`const w = window.innerWidth`)).toEqual(["window"]);
    expect(reads(`const saved = localStorage.getItem("a")`)).toEqual(["localStorage"]);
    expect(reads(`const wide = computed(() => window.innerWidth > 800)`)).toEqual(["window"]);
    expect(reads(`const dark = typeof document !== "undefined" && document.body.dataset.dark`)).toEqual(["document", "document"]);
  });

  it("does not flag a read that only runs in the browser", () => {
    expect(reads(`onMounted(() => { width.value = window.innerWidth })`)).toEqual([]);
    expect(reads(`function save() { localStorage.setItem("a", "b") }`)).toEqual([]);
    expect(reads(`const onClick = () => { document.title = "x" }`)).toEqual([]);
    expect(reads(`watch(open, () => { document.body.classList.toggle("x") })`)).toEqual([]);
  });

  it("reads the plain script block as well as script setup", () => {
    const source = `<script>\nconst w = window.innerWidth\n</script>\n<script setup>\nconst d = document.title\n</script>\n<template><p /></template>`;
    const message = describeIslandBrowserGlobalReads("Both", "/app/Both.vue", source);
    expect(message).toContain("window (/app/Both.vue:2)");
    expect(message).toContain("document (/app/Both.vue:5)");
  });

  it("does not flag a local, a prop or a type that shares a browser global's name", () => {
    expect(reads(`const location = "home"; const history = []; const screen = 1`)).toEqual([]);
    expect(reads(`const props = defineProps<{ location: string; window: number }>()`)).toEqual([]);
    expect(reads(`const { location, history } = props`)).toEqual([]);
    expect(reads(`function go(window: number) { return window }`)).toEqual([]);
    expect(reads(`const d: Document = document; const w = d.defaultView`)).toEqual(["document"]);
  });

  it("does not flag a local that is read back, even when it is named after a global", () => {
    expect(reads(`const location = useRoute().path\nconst here = location`)).toEqual([]);
    expect(reads(`const window = { innerWidth: 1 }\nconst w = window`)).toEqual([]);
  });

  it("does not flag a property or a binding that merely shares the name", () => {
    expect(reads(`const o = { window: 1 }; o.window; const { document: d } = o`)).toEqual([]);
    expect(reads(`const location = "home"`)).toEqual([]);
  });

  it("names the island, the file and line, and the client-only flag", () => {
    const source = `<script setup lang="ts">\nimport { ref } from "vue"\nconst w = window.innerWidth\n</script>\n<template><p>{{ w }}</p></template>\n`;
    const message = describeIslandBrowserGlobalReads("Sizer", "/app/islands/vue/Sizer.vue", source);
    expect(message).toContain('island "Sizer"');
    expect(message).toContain("window (/app/islands/vue/Sizer.vue:3)");
    expect(message).toContain('client-only');
    expect(describeIslandBrowserGlobalReads("Calm", "/app/Calm.vue", `<script setup>\nconst n = 1\n</script>\n<template><p /></template>`)).toBeNull();
  });
});

describe("island server build", () => {
  async function buildApp(server: "bundle" | "modules") {
    const root = path.join(os.tmpdir(), `resux-island-ssr-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "islands", "vue"), { recursive: true });
    // The server bundle imports vue at run time through the framework's subpaths, so the app carries the two packages an
    // installed app has: the framework, and vue beside it. Nothing else is reachable, which is what makes the relocation
    // test below mean something.
    await mkdir(path.join(root, "node_modules", "resuxjs"), { recursive: true });
    await writeFile(
      path.join(root, "node_modules", "resuxjs", "package.json"),
      JSON.stringify({
        name: "resuxjs",
        type: "module",
        exports: {
          "./vue-runtime": "./vue-runtime.mjs",
          "./vue-server-renderer": "./vue-server-renderer.mjs",
        },
      }),
    );
    await writeFile(path.join(root, "node_modules", "resuxjs", "vue-runtime.mjs"), 'export * from "vue/dist/vue.runtime.esm-bundler.js";\n');
    await writeFile(path.join(root, "node_modules", "resuxjs", "vue-server-renderer.mjs"), 'export * from "vue/server-renderer";\n');
    await symlink(path.join(process.cwd(), "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
    await writeFile(
      path.join(root, "islands", "vue", "Counter.vue"),
      `<script setup lang="ts">\nimport { ref } from "vue"\ndefineProps<{ label: string }>()\nconst n = ref(0)\n</script>\n<template>\n  <button class="counter" @click="n++">{{ label }} {{ n }}</button>\n</template>\n`,
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Counter" :props="{ label: 'Taps' }" /></main></template>`);
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    await buildProject(root, path.join(root, ".resux"), { server } as never);
    return root;
  }

  it("a bundled build gives the manifest a renderer that renders the island with its props", async () => {
    const root = await buildApp("bundle");
    const bundle = path.join(root, ".resux", "server-bundle", "index.mjs");
    const manifest = await import(`${pathToFileURL(bundle).href}?t=${Date.now()}`);
    expect(typeof manifest.vueIslandRenderers?.Counter).toBe("function");
    const html: string = await manifest.vueIslandRenderers.Counter({ label: "Taps" });
    expect(html).toContain('<button class="counter">Taps 0</button>');
  }, 180_000);

  it("carries vue inside the island's server chunk instead of importing it from the app root", async () => {
    const root = await buildApp("bundle");
    const dir = path.join(root, ".resux", "server-bundle", "chunks");
    const files = (await readdir(dir)).filter((file) => file.endsWith(".mjs"));
    expect(files.length).toBeGreaterThan(0);
    const sources = await Promise.all(files.map((file) => readFile(path.join(dir, file), "utf8")));
    const joined = sources.join("\n");
    // The built server imports these chunks at request time, and a bare specifier resolves from the app root: an app
    // whose root cannot see vue (an isolated installer) then fails to render the island and serves it client-only.
    // The specifier has to resolve from the app root, where the built server imports this chunk at request time. A bare
    // "vue" does not under an isolated installer, and an absolute path resolves only on the machine that built it, so
    // the chunk must name neither: both shapes have shipped and both were wrong.
    expect(joined).not.toMatch(/from\s*["']vue(\/[^"']*)?["']/);
    expect(joined).not.toMatch(/from\s*["']\/[^"']*["']/);
    expect(joined).not.toMatch(/from\s*["'][A-Za-z]:[\\/][^"']*["']/);
    expect(joined).not.toMatch(/from\s*["']\\[^"']*["']/);
    expect(joined).toContain("resuxjs/vue-runtime");
    expect(joined).toContain("resuxjs/vue-server-renderer");
    expect(joined).toContain("createSSRApp");
  }, 180_000);

  it("renders the island from a deployed .resux whose app root cannot see vue", async () => {
    const built = await buildApp("bundle");
    const deploy = path.join(os.tmpdir(), `resux-island-deploy-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await cp(path.join(built, ".resux"), path.join(deploy, ".resux"), { recursive: true });
    // What a deploy ships: the built output, and the framework. vue is reachable only through the framework's own
    // install, which is the shape #772 and #774 were about - the app root is not where vue lives.
    const framework = path.join(deploy, "node_modules", "resuxjs");
    await mkdir(framework, { recursive: true });
    await writeFile(
      path.join(framework, "package.json"),
      JSON.stringify({
        name: "resuxjs",
        type: "module",
        exports: {
          "./runtime": "./runtime.mjs",
          "./vue-runtime": "./vue-runtime.mjs",
          "./vue-server-renderer": "./vue-server-renderer.mjs",
        },
      }),
    );
    // The three subpaths the built server names: index.mjs asks for resuxjs/runtime, the island chunk for the other two.
    // The runtime behind ./runtime is this checkout's dist/runtime, by absolute file URL: it stands in for the framework
    // an app installs, and it comes from the repository rather than from the deploy copy. Nothing under test is affected
    // - the island chunk, which is the artifact that had to be relocatable, is the copied one, and both wrong shapes
    // fail from the deploy tree - but this is not a byte-for-byte deploy.
    await writeFile(path.join(framework, "runtime.mjs"), `export * from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), "dist", "runtime", "index.js")).href)};\n`);
    await writeFile(path.join(framework, "vue-runtime.mjs"), 'export * from "vue/dist/vue.runtime.esm-bundler.js";\n');
    await writeFile(path.join(framework, "vue-server-renderer.mjs"), 'export * from "vue/server-renderer";\n');
    await mkdir(path.join(framework, "node_modules"), { recursive: true });
    await symlink(path.join(process.cwd(), "node_modules", "vue"), path.join(framework, "node_modules", "vue"), "dir");
    try {
      // The deployed root cannot see vue at all, so the child process below fails on a chunk that names it either way:
      // bare, which does not resolve from an app root that carries only the framework, or by an absolute path into the
      // machine that built it, which is what the artifact did before #774. Both shapes shipped, and both left an island
      // that only renders client-side.
      expect(() => createRequire(path.join(deploy, "noop.cjs")).resolve("vue")).toThrow();

      const dir = path.join(deploy, ".resux", "server-bundle", "chunks");
      const sources = await Promise.all(
        (await readdir(dir)).filter((file) => file.endsWith(".mjs")).map((file) => readFile(path.join(dir, file), "utf8")),
      );
      const joined = sources.join("\n");
      // The build root is not on the deploy machine, so no import may name it. (Vue writes the component's own path
      // into `__file` for its dev warnings; that is a string, not a specifier, and it does not resolve anything.)
      const escapedBuilt = built.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(joined).not.toMatch(new RegExp(`from\\s*["']${escapedBuilt}`));

      // Rendered in a child process, not in this one: vitest resolves a bare specifier through the repository's own
      // node_modules whatever file names it, so an in-process import would render a chunk that cannot render on the
      // deploy machine. A fresh node process resolves the chunk's imports from the deploy root, the way a server does.
      const bundle = pathToFileURL(path.join(deploy, ".resux", "server-bundle", "index.mjs")).href;
      const script = `const manifest = await import(${JSON.stringify(bundle)});\n`
        + `process.stdout.write(await manifest.vueIslandRenderers.Counter({ label: "Taps" }));`;
      const rendered = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: deploy, encoding: "utf8" });
      expect(rendered.stderr).not.toContain("ERR_MODULE_NOT_FOUND");
      expect(rendered.status).toBe(0);
      expect(rendered.stdout).toContain('<button class="counter">Taps 0</button>');
    } finally {
      await rm(deploy, { recursive: true, force: true });
    }
  }, 180_000);

  it("the built client entry tells a server-rendered container from any other", async () => {
    const root = await buildApp("bundle");
    const dir = path.join(root, ".resux", "client", "vue-islands");
    const files = (await readdir(dir)).filter((file) => file.startsWith("Counter"));
    expect(files.length).toBe(1);
    // The entry under its hashed name only re-exports the module that holds the code.
    const stub = await readFile(path.join(dir, files[0]!), "utf8");
    const target = /from "(\.\.\/runtime\/vue-islands\/[^"]+)"/.exec(stub)?.[1];
    expect(target).toBeTruthy();
    const entry = await readFile(path.join(dir, target!), "utf8");
    expect(entry).toContain("data-rx-vue-ssr");
  }, 180_000);

  it("stops the build, naming the islands, when they cannot be compiled for the server", async () => {
    // The island imports the client runtime by its fixed name: the browser build resolves it, the server build cannot,
    // so the islands cannot be compiled for the server. The app still builds and the page still works.
    const root = path.join(os.tmpdir(), `resux-island-ssr-fail-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "islands", "vue"), { recursive: true });
    await symlink(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"), "dir");
    await writeFile(
      path.join(root, "islands", "vue", "Counter.vue"),
      `<script setup lang="ts">\nimport "/__resux/runtime-client.mjs"\n</script>\n<template>\n  <button class="counter">Taps</button>\n</template>\n`,
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Counter" /></main></template>`);
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    // This used to warn and serve every island client-only, which is a page that renders server-side with its island
    // silently gone. It stops the build now, names the islands, and points at the explicit opt-out.
    await expect(buildProject(root, path.join(root, ".resux"), { server: "bundle" } as never)).rejects.toThrow(
      /could not be compiled for the server[\s\S]*Every island in this app \(Counter\) would be served as an empty container[\s\S]*islands: \{ server: "client-only" \}/,
    );
  }, 180_000);

  it("builds the same app, writing no renderer, when the config asks for browser-only islands", async () => {
    // The app has said its islands are client-only, so the build does not compile one for the server at all: this
    // island could never compile for the server anyway, and a build that asked for client-only islands must not fail
    // on a renderer it was never going to write.
    const root = path.join(os.tmpdir(), `resux-island-ssr-client-only-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "islands", "vue"), { recursive: true });
    await symlink(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"), "dir");
    await writeFile(
      path.join(root, "islands", "vue", "Counter.vue"),
      `<script setup lang="ts">\nimport "/__resux/runtime-client.mjs"\n</script>\n<template>\n  <button class="counter">Taps</button>\n</template>\n`,
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Counter" /></main></template>`);
    await writeFile(
      path.join(root, "resux.config.ts"),
      `export default defineResuxConfig({ islands: { server: "client-only" } })`,
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await buildProject(root, path.join(root, ".resux"), { server: "bundle" } as never);
      const said = warn.mock.calls.map((call) => String(call[0])).join("\n");
      expect(said).toMatch(/islands\.server is "client-only"[\s\S]*every island in this app \(Counter\) is served as an empty container/);
      const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
      expect(manifest).not.toContain("vueIslandRenderers");
      const bundle = await readFile(path.join(root, ".resux", "server-bundle", "index.mjs"), "utf8");
      expect(bundle).toContain("export");
    } finally {
      warn.mockRestore();
    }
  }, 180_000);

  it("a manifest left by an earlier browser-only build cannot vouch for a build that failed", async () => {
    // The deploy step trusts the opt-out recorded in the server manifest, so that record has to belong to the build
    // being deployed. An app that asked for browser-only islands once, then dropped the setting and broke its island,
    // must not deploy on the strength of the marker an earlier build left in the output directory.
    const root = path.join(os.tmpdir(), `resux-island-ssr-stale-optout-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "islands", "vue"), { recursive: true });
    await mkdir(path.join(root, ".resux", "server"), { recursive: true });
    await symlink(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"), "dir");
    await writeFile(
      path.join(root, "islands", "vue", "Counter.vue"),
      `<script setup lang="ts">\nimport "/__resux/runtime-client.mjs"\n</script>\n<template>\n  <button class="counter">Taps</button>\n</template>\n`,
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Counter" /></main></template>`);
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    // What an earlier build with islands: { server: "client-only" } would have left behind.
    const manifestPath = path.join(root, ".resux", "server", "manifest.mjs");
    await writeFile(
      manifestPath,
      'export const vueIslands = {\n  "Counter": "/__resux/vue-islands/Counter.mjs"\n};\nexport const islandsServer = "client-only";\n',
      "utf8",
    );

    await expect(buildProject(root, path.join(root, ".resux"), { server: "bundle" } as never)).rejects.toThrow(
      /would be served as an empty container/,
    );
    // The build rewrote the manifest before it stopped, so the old marker is gone and the deploy step refuses.
    const written = await readFile(manifestPath, "utf8");
    expect(written).not.toContain("islandsServer");
    expect(written).toContain("Counter");
    // The manifest is written before the island server build, because the bundle compiles the manifest itself, so a
    // failed build leaves a manifest that declares renderers and no bundle to carry them. The deploy step refuses that
    // shape too, which is why this asserts the refusal rather than one particular sentence.
    await expect(ensureResuxServerBundle(root, [path.join(root, "function", ".resux", "server-bundle")])).rejects.toThrow(
      /Resux deployment is missing/,
    );
  }, 180_000);

  it("an unbundled build writes no server island entry and no renderer export", async () => {
    const root = await buildApp("modules");
    const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
    expect(manifest).not.toContain("vueIslandRenderers");
    // The count comes from the build that found the islands, not from a reader counting the list afterwards, so it is
    // there whether or not a renderer was written.
    expect(manifest).toContain("export const vueIslandCount = 1;");
    await expect(readFile(path.join(root, ".resux", "server", "vue-islands", "Counter.mjs"), "utf8")).rejects.toThrow();
  }, 180_000);
});
