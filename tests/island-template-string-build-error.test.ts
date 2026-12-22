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

// The build names the island with the platform's separator, so the expectation is built the same way: a literal
// "islands/Tpl.ts" in the pattern is a Windows failure about the test, not about the build.
const escapeForRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pathPattern = (...parts: string[]): string => escapeForRegExp(path.join(...parts));

it("fails the build for a template-string island when it is the app's only island", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Tpl" /></main></template>`,
    "islands/Tpl.ts": TEMPLATE_ISLAND,
  })).rejects.toThrow(new RegExp(`${pathPattern("islands", "Tpl.ts")}.*cannot render anything`));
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
  })).rejects.toThrow(new RegExp(`${pathPattern("islands", "One.ts")}, ${pathPattern("islands", "Two.ts")}`));
});

it("builds an app with no island directory", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main>plain</main></template>`,
  })).resolves.toBeUndefined();
});

// The check reads the module's syntax tree. These are the three shapes a pattern keyed on `template` + a colon + a
// quote misses, and each one is the same property to the parser: a quoted key, a double-quoted key, and a comment
// between the key and the colon. A regex-based check passed all three and shipped the hole.
it("fails the build for a single-quoted template key", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Tpl" /></main></template>`,
    "islands/Tpl.ts": `export default { 'template': \`<div>{{ n }}</div>\` };\n`,
  })).rejects.toThrow(/cannot render anything/);
});

it("fails the build for a double-quoted template key", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Tpl" /></main></template>`,
    "islands/Tpl.ts": `export default { "template": "<div>{{ n }}</div>" };\n`,
  })).rejects.toThrow(/cannot render anything/);
});

it("fails the build when a comment sits between the key and the colon", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Tpl" /></main></template>`,
    "islands/Tpl.ts": `export default { template /* the island's markup */ : "<div>{{ n }}</div>" };\n`,
  })).rejects.toThrow(/cannot render anything/);
});

it("does not fail for a template property whose value is not a string", async () => {
  await expect(buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Fine" /></main></template>`,
    "islands/Fine.ts": `const markup = "<div>{{ n }}</div>";\nexport default { render: () => null, template: markup, other: "template: not a key" };\n`,
  })).resolves.toBeUndefined();
});
