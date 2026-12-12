import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";
import { RESUX_DOCS_BASE, resuxDocsUrl } from "../src/docs-links.js";

// Every user-facing message that pointed at https://resux.dev pointed at a host with no DNS record: a resumability
// compile error or a Halal Core build failure sent the user to a dead link. The docs are published from the resux-docs
// repository on GitHub Pages, where /guide/resumability-handlers and /guide/getting-started both exist.

function compileMessage(template: string): string {
  try {
    compileVueSource(
      `<script setup lang="ts"></script>\n\n<template>\n${template}\n</template>`,
      { file: "Page.vue", id: "m0", name: "Page" },
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the template to fail to compile");
}

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await sourceFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      files.push(full);
    }
  }
  return files;
}

describe("a message that points at the docs", () => {
  it("uses the published docs URL", () => {
    expect(RESUX_DOCS_BASE).toBe("https://mahmoudabdalrhmanmohamed.github.io/resux-docs");
    expect(resuxDocsUrl("guide/getting-started")).toBe(`${RESUX_DOCS_BASE}/guide/getting-started`);
  });

  it("sends a resumability compile error to the real resumability page", () => {
    const text = compileMessage(`<button @click="missing()">Go</button>`);
    expect(text).toContain("https://mahmoudabdalrhmanmohamed.github.io/resux-docs/guide/resumability-handlers");
    expect(text).not.toContain("resux.dev");
  });

  it("leaves no message in the framework pointing at resux.dev", async () => {
    const root = path.resolve(import.meta.dirname, "../src");
    const offenders: string[] = [];
    for (const file of await sourceFiles(root)) {
      const text = await readFile(file, "utf8");
      if (text.includes("resux.dev")) {
        offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
