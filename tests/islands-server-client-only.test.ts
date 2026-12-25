import { describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// `islands.server: "client-only"` is a rendering decision. It used to be a failure-path switch: the build compiled an
// island renderer, rendered the island on the server when that worked, and only fell back to browser-only islands when
// the island server build failed. A setting named client-only that server-renders whenever it can is the setting not
// doing what its name says, so it now decides rendering: no island renderer is written at all, and a build that would
// have failed the island server build has nothing to fail.
//
// The negative control matters as much as the positive one: a build without the setting must still write the renderer,
// or the test would pass on a build that stopped rendering islands for everybody.

async function createApp(config: string) {
  const root = path.join(os.tmpdir(), `resux-islands-client-only-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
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
  await writeFile(path.join(root, "resux.config.ts"), config);
  return root;
}

async function buildApp(config: string) {
  const root = await createApp(config);
  await buildProject(root, path.join(root, ".resux"), { server: "bundle" });
  return root;
}

const exists = (target: string) => stat(target).then(() => true, () => false);

describe('islands.server: "client-only" decides rendering, not only the failure path', () => {
  it("writes no island renderer, records the choice, and says what it ships", async () => {
    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    let root = "";
    try {
      root = await buildApp('export default defineResuxConfig({ islands: { server: "client-only" } })');
    } finally {
      warnSpy.mockRestore();
    }
    try {
      const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
      // The island is still an island: the browser is told where its module is, and the deploy step can count it.
      expect(manifest).toContain("export const vueIslands = {");
      expect(manifest).toContain("Counter");
      expect(manifest).toContain("export const vueIslandCount = 1;");
      // The choice is recorded, which is what makes a deploy warn instead of refusing this artifact.
      expect(manifest).toContain('export const islandsServer = "client-only";');
      // And nothing renders it on the server: no renderer, and no island server module to render from.
      expect(manifest).not.toContain("vueIslandRenderers");
      expect(await exists(path.join(root, ".resux", "server", "vue-islands"))).toBe(false);
      const bundle = await readFile(path.join(root, ".resux", "server-bundle", "index.mjs"), "utf8");
      expect(bundle).not.toContain("vueIslandRenderers");

      const said = warnings.join("\n");
      expect(said).toContain('islands.server is "client-only"');
      expect(said).toContain("Counter");
      expect(said).toContain("served as an empty container");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("still renders the island on the server when the setting is absent", async () => {
    // The negative control. Without it, a build that stopped rendering every island would pass the test above.
    const root = await buildApp("export default defineResuxConfig({})");
    try {
      const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
      expect(manifest).toContain("export const vueIslandRenderers = {");
      expect(manifest).not.toContain("islandsServer");
      expect(await exists(path.join(root, ".resux", "server", "vue-islands"))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("stops the build on a value it cannot act on, instead of rendering islands the app did not ask for", async () => {
    // A typo here used to be read as the default: `server: "clientonly"` is not "client-only", so the build rendered
    // islands on the server and said nothing, which is the substitution the setting exists to make impossible.
    const root = await createApp('export default defineResuxConfig({ islands: { server: "clientonly" } })');
    try {
      await expect(buildProject(root, path.join(root, ".resux"), { server: "bundle" })).rejects.toThrow(
        /"islands\.server" is "clientonly"[\s\S]*accepted values are "required"[\s\S]*and "client-only"/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it("stops the build when islands is not an object", async () => {
    const root = await createApp('export default defineResuxConfig({ islands: "client-only" })');
    try {
      await expect(buildProject(root, path.join(root, ".resux"), { server: "bundle" })).rejects.toThrow(
        /"islands" must be an object, but it is a string[\s\S]*islands: \{ server: "client-only" \}/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);
});
