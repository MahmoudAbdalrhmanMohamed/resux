import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// An island file with a template string cannot be compiled by the island build, so it renders nothing. The warning
// existed but only ran when the app also had a .vue island, which left the app whose only island is a .ts file silent:
// a page with a hole in it and nothing to explain the hole.

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildIslandApp(files: Record<string, string>): Promise<string[]> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-template-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "island-template", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  for (const [relative, contents] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), contents);
  }
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await buildProject(root);
    return warn.mock.calls.map((call) => String(call[0] ?? ""));
  } finally {
    warn.mockRestore();
  }
}

const TEMPLATE_ISLAND = `export default { template: \`<div>{{ n }}</div>\` };\n`;

it("warns about a template-string island when it is the app's only island", async () => {
  const warnings = await buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Tpl" /></main></template>`,
    "islands/Tpl.ts": TEMPLATE_ISLAND,
  });

  expect(warnings.join("\n")).toContain("renders nothing");
});

it("warns when the app also has a .vue island", async () => {
  const warnings = await buildIslandApp({
    "pages/index.vue": `<template><main><VueIsland name="Real" /><VueIsland name="Tpl" /></main></template>`,
    "islands/vue/Real.vue": `<script setup>const n = 1;</script>\n\n<template><b>{{ n }}</b></template>`,
    "islands/Tpl.ts": TEMPLATE_ISLAND,
  });

  expect(warnings.join("\n")).toContain("renders nothing");
});

it("stays quiet for an app with no island directory", async () => {
  const warnings = await buildIslandApp({
    "pages/index.vue": `<template><main>plain</main></template>`,
  });

  expect(warnings.join("\n")).not.toContain("renders nothing");
});
