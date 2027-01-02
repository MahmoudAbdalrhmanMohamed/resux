import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// Where a trigger typo is reported. The build checks the trigger on <VueIsland> (VUE_ISLAND_TRIGGERS) and nothing else:
// a static data-resux-trigger on a client enhancement reaches the browser unchecked, and the client's
// normalizeEnhancementTrigger warning is the only place it is named. The client comment used to claim a static attribute
// was "checked at build time", which was true only for the island path. This pins the boundary so the comment cannot
// drift back into being wrong.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildAndCollectWarnings(pageSource: string, extraFiles: Record<string, string> = {}): Promise<string[]> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-trigger-scope-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "trigger-scope", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), pageSource);
  for (const [relative, contents] of Object.entries(extraFiles)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }

  const warnings: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map((arg) => String(arg)).join(" "));
  });
  try {
    await buildProject(root);
  } finally {
    spy.mockRestore();
  }
  return warnings;
}

describe("a trigger typo is reported by the build only for an island", () => {
  it("does not warn for a static data-resux-trigger on a client enhancement", async () => {
    const warnings = await buildAndCollectWarnings(
      '<template><main><div data-resux-enhancement="demo" data-resux-trigger="pointerdown">hello</div></main></template>',
    );
    expect(warnings.filter((line) => /trigger/i.test(line))).toEqual([]);
  });

  it("still warns for an island trigger the runtime does not know", async () => {
    const warnings = await buildAndCollectWarnings(
      '<template><main><VueIsland name="Counter" trigger="pointerdown"><button>Clicked 0</button></VueIsland></main></template>',
      {
        "islands/vue/Counter.vue":
          '<script setup lang="ts">\nimport { ref } from "vue";\nconst count = ref(0);\n</script>\n<template><button @click="count++">Clicked {{ count }}</button></template>\n',
      },
    );
    expect(warnings.some((line) => /pointerdown/.test(line) && /trigger/i.test(line))).toBe(true);
  });
});
