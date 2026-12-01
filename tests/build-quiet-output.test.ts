import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

describe("build output", () => {
  it("does not print the client Vite config to the console", async () => {
    const root = path.join(os.tmpdir(), `resux-quiet-build-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "quiet", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), `<script setup>\nimport { ref } from "resuxjs"\nconst n = ref(0)\nfunction add() { n.value += 1 }\n</script>\n<template><button @click="add">{{ n }}</button></template>`);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await buildProject(root, path.join(root, ".resux"), { vite: "build" });
      const printed = log.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
      expect(printed).not.toContain("viteConfig");
      expect(printed).not.toContain('"configFile"');
    } finally {
      log.mockRestore();
    }
  }, 60000);
});
