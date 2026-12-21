import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";

// An island file with a template string cannot be compiled by the island build, so it renders nothing: the page ships
// with a hole in it. That stops the build rather than printing a warning, because nothing about the result is usable,
// and a warning is the kind of line a CI log swallows. The check is a pattern match, and the message says so.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildIslandApp(files: Record<string, string>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-template-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "island-template", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  for (const [relative, contents] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), contents);
  }
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  await buildProject(root);
}

const TEMPLATE_ISLAND = `export default { template: \`<div>{{ n }}</div>\` };\n`;

it("fails the build for a template-string island when it is the app's only island", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Tpl" /></main></template>`,
    "islands/Tpl.ts": TEMPLATE_ISLAND,
  })).rejects.toThrow(/islands\/Tpl\.ts.*cannot render anything/);
});

it("fails the build even when the app also has a .vue island", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Real" /><VueIsland name="Tpl" /></main></template>`,
    "islands/vue/Real.vue": `<script setup>const n = 1;</script>\n\n<template><b>{{ n }}</b></template>`,
    "islands/Tpl.ts": TEMPLATE_ISLAND,
  })).rejects.toThrow(/cannot render anything/);
});

it("names every offending island in one error", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="One" /><VueIsland name="Two" /></main></template>`,
    "islands/One.ts": TEMPLATE_ISLAND,
    "islands/Two.ts": TEMPLATE_ISLAND,
  })).rejects.toThrow(/islands\/One\.ts, islands\/Two\.ts/);
});

it("builds an app with no island directory", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main>plain</main></template>`,
  })).resolves.toBeUndefined();
});
