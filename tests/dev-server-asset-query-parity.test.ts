import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";

// The production server bundle refuses Vite's browser-only import suffixes (?raw, ?inline, ?worker) through
// serverAssetQueryGuard. That guard is a bundler plugin, and in dev the server modules never reach a bundler: they go
// through the module compiler. So `resux dev` accepted a server module the build refuses. These two cases pin the rule
// where the dev server compiles server files, and pin that a client module is untouched.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function devApp(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-asset-query-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

const buildInDev = (root: string) => buildProject(root, path.join(root, ".resux"), { vite: "dev", server: "modules" });

describe("dev and the build refuse the same server asset queries", () => {
  it("refuses a server handler that imports a browser-only suffix", async () => {
    const root = await devApp({
      "pages/index.vue": "<template><main>Home</main></template>",
      "server/api/note.get.ts": 'import note from "../../note.txt?raw";\nexport default defineEventHandler(() => ({ note }));\n',
      "note.txt": "hello\n",
    });

    await expect(buildInDev(root)).rejects.toThrow(/Vite's `\?raw` import suffix is resolved by the bundler/);
  }, 120000);

  it("still compiles a client module that imports the same suffix", async () => {
    const root = await devApp({
      "pages/index.vue": '<script setup>import note from "../note.txt?raw";</script>\n<template><main>{{ note }}</main></template>\n',
      "note.txt": "hello\n",
    });

    await expect(buildInDev(root)).resolves.toBeTruthy();
  }, 120000);
});
