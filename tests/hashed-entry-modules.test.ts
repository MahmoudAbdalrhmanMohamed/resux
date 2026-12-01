import { mkdir, readFile, readdir, writeFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function buildApp(name: string, buttonLabel = "add", existingRoot?: string): Promise<string> {
  const root = existingRoot ?? path.join(os.tmpdir(), `resux-hashed-entries-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  await write(root, "package.json", JSON.stringify({ name: "same-app", private: true, type: "module" }));
  await write(root, "pages/index.vue", `<script setup>\nimport { ref } from "resuxjs"\nconst count = ref(0)\nfunction add() { count.value += 1 }\n</script>\n<template><main><button @click="add">${buttonLabel} {{ count }}</button></main></template>`);
  await write(root, "pages/about.vue", `<script setup>\nimport { ref } from "resuxjs"\nconst n = ref(0)\nfunction inc() { n.value += 1 }\n</script>\n<template><main><button @click="inc">{{ n }}</button></main></template>`);
  await write(root, "plugins/hello.client.ts", `export default defineResuxPlugin(() => {})\n`);
  await write(root, "middleware/guard.ts", `export default defineResuxRouteMiddleware(() => {})\n`);
  await write(root, "islands/vue/CounterIsland.vue", `<script setup>import { ref } from "vue"; const c = ref(0)</script><template><button @click="c++">{{ c }}</button></template>`);
  await buildProject(root, path.join(root, ".resux"), { vite: "build" });
  return root;
}

async function loadManifest(root: string): Promise<any> {
  return import(`${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}-${Math.random()}`);
}

const HASHED_ENTRY = /^\/__resux\/runtime\/(handlers|plugins|middleware|vue-islands)\/[\w-]+\.[A-Za-z0-9_-]+\.mjs$/;

describe("content-hashed entry modules", () => {
  // `resux build` runs with NODE_ENV=production; vitest sets NODE_ENV=test, which would build Vue islands in dev mode.
  beforeAll(() => { vi.stubEnv("NODE_ENV", "production"); });
  afterAll(() => { vi.unstubAllEnvs(); });

  it("references every handler, plugin, middleware and island by a hashed URL that exists on disk", async () => {
    const root = await buildApp("refs");
    const manifest = await loadManifest(root);
    const client = path.join(root, ".resux", "client");
    const urls: string[] = [
      ...Object.values<string>(manifest.modules),
      ...Object.values<string>(manifest.vueIslands),
      ...manifest.clientPlugins.map((entry: { src: string }) => entry.src),
      ...manifest.clientMiddleware.map((entry: { src: string }) => entry.src),
    ];
    expect(urls.length).toBeGreaterThanOrEqual(5);
    for (const url of urls) {
      expect(url).toMatch(HASHED_ENTRY);
      await access(path.join(client, url.replace("/__resux/", "")));
    }
  }, 120000);

  it("keeps the fixed names as thin re-exports of the hashed files", async () => {
    const root = await buildApp("stubs");
    const manifest = await loadManifest(root);
    const client = path.join(root, ".resux", "client");
    for (const [id, url] of Object.entries<string>(manifest.modules)) {
      const stub = await readFile(path.join(client, "handlers", `${id}.mjs`), "utf8");
      expect(stub).toBe(`export * from "../${url.replace("/__resux/", "")}";\nexport { default } from "../${url.replace("/__resux/", "")}";\n`);
    }
    const island = await readFile(path.join(client, "vue-islands", "CounterIsland.mjs"), "utf8");
    expect(island).toContain("export { default }");
  }, 120000);

  it("lists the hashed plugin files in the fixed client-enhancements module", async () => {
    const root = await buildApp("enhancements");
    const manifest = await loadManifest(root);
    const source = await readFile(path.join(root, ".resux", "client", "client-enhancements.mjs"), "utf8");
    const pluginSrc = manifest.clientPlugins.map((entry: { src: string }) => entry.src);
    expect(pluginSrc.length).toBeGreaterThan(0);
    for (const src of pluginSrc) {
      if (source.includes("/__resux/plugins/")) {
        throw new Error("client-enhancements.mjs still imports a fixed plugin name");
      }
      expect(src).toMatch(HASHED_ENTRY);
    }
  }, 120000);

  it("changes only the hash of an entry whose source changed", async () => {
    const root = await buildApp("hash", "add");
    const firstManifest = await loadManifest(root);
    const first = { modules: { ...firstManifest.modules }, clientPlugins: [...firstManifest.clientPlugins] };
    await buildApp("hash", "plus", root);
    const second = await loadManifest(root);
    const changed = Object.keys(first.modules).filter((id) => first.modules[id] !== second.modules[id]);
    const same = Object.keys(first.modules).filter((id) => first.modules[id] === second.modules[id]);
    expect(changed.length).toBeGreaterThan(0);
    expect(same.length).toBeGreaterThan(0);
    expect(changed).toHaveLength(1);
    expect(first.clientPlugins.map((e: { src: string }) => e.src)).toEqual(second.clientPlugins.map((e: { src: string }) => e.src));
  }, 120000);

  it("does not leave a fixed-name copy of the module body behind", async () => {
    const root = await buildApp("nocopy");
    const handlers = await readdir(path.join(root, ".resux", "client", "handlers"));
    for (const name of handlers) {
      const source = await readFile(path.join(root, ".resux", "client", "handlers", name), "utf8");
      expect(source.length).toBeLessThan(200);
    }
  }, 120000);

  it("gives identical entry URLs and file bytes when the same source is built in two different folders", async () => {
    const rootA = await buildApp("repro-a");
    const rootB = await buildApp("repro-b");
    expect(rootA).not.toBe(rootB);
    const manifestA = await loadManifest(rootA);
    const manifestB = await loadManifest(rootB);
    expect(manifestA.modules).toEqual(manifestB.modules);
    expect(manifestA.vueIslands).toEqual(manifestB.vueIslands);
    expect(manifestA.clientPlugins.map((e: { src: string }) => e.src)).toEqual(manifestB.clientPlugins.map((e: { src: string }) => e.src));
    expect(manifestA.clientMiddleware.map((e: { src: string }) => e.src)).toEqual(manifestB.clientMiddleware.map((e: { src: string }) => e.src));
    expect(manifestA.runtimeClientSrc).toBe(manifestB.runtimeClientSrc);
    const files = async (root: string) => {
      const out: Record<string, string> = {};
      for (const dir of ["runtime/handlers", "runtime/plugins", "runtime/middleware", "runtime/vue-islands"]) {
        for (const name of await readdir(path.join(root, ".resux", "client", dir))) {
          out[`${dir}/${name}`] = await readFile(path.join(root, ".resux", "client", dir, name), "utf8");
        }
      }
      return out;
    };
    const a = await files(rootA);
    const b = await files(rootB);
    expect(Object.keys(a).length).toBeGreaterThanOrEqual(5);
    expect(a).toEqual(b);
  }, 120000);

  it("does not put the project folder in any browser module", async () => {
    const root = await buildApp("no-paths");
    const clientDir = path.join(root, ".resux", "client");
    const walk = async (dir: string): Promise<string[]> => {
      const out: string[] = [];
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...await walk(full));
        else if (entry.name.endsWith(".mjs")) out.push(full);
      }
      return out;
    };
    const modules = await walk(clientDir);
    expect(modules.length).toBeGreaterThanOrEqual(5);
    for (const file of modules) {
      expect(await readFile(file, "utf8")).not.toContain(path.basename(root));
    }
  }, 120000);
});
