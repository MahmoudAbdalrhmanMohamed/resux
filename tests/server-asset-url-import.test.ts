import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function buildAssetUrlFixture() {
  const root = path.join(os.tmpdir(), `resux-asset-url-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "resux-asset-url-fixture"), { recursive: true });
  await writeFile(
    path.join(root, "node_modules", "resux-asset-url-fixture", "package.json"),
    JSON.stringify({ name: "resux-asset-url-fixture", version: "1.0.0", main: "index.js", type: "module" }),
  );
  await writeFile(path.join(root, "node_modules", "resux-asset-url-fixture", "index.js"), "export const value = 1;\n");
  await writeFile(path.join(root, "node_modules", "resux-asset-url-fixture", "worker.mjs"), "export const worker = true;\n");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup lang="ts">
import workerUrl from 'resux-asset-url-fixture/worker.mjs?url'
</script>

<template><main><p>{{ workerUrl }}</p></main></template>
`,
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n");
  const result = await buildProject(root);
  const serverBundle = await readFile(path.join(result.outDir, "server-bundle", "index.mjs"), "utf8");
  return { result, serverBundle };
}

describe("server build: Vite asset queries", () => {
  it("resolves a ?url import instead of leaving a specifier Node cannot import", async () => {
    const { serverBundle } = await buildAssetUrlFixture();
    expect(serverBundle).not.toContain("resux-asset-url-fixture/worker.mjs?url");
    // Vite inlines a small asset as a data URL and emits a hashed file for a large one; both are resolved references.
    expect(serverBundle).toMatch(/data:text\/javascript;base64,|worker[-.][A-Za-z0-9_-]+\.mjs/);
  }, 120000);
});
