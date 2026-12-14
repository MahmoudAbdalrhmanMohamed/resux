import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// An island's trigger falls back to "immediate" when the value is not one Resux knows, which is the most expensive
// behaviour a trigger can have: the island mounts, and downloads its JavaScript, at page load. A typo such as
// trigger="pointerdown" therefore bought every visitor the download the author was trying to defer, silently. The build
// now names the value and lists the accepted ones.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildWithTrigger(trigger: string): Promise<string[]> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-trigger-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "island-trigger", private: true, type: "module" }));
  await writeFile(
    path.join(root, "islands", "vue", "Counter.vue"),
    '<script setup lang="ts">\nimport { ref } from "vue";\nconst count = ref(0);\n</script>\n<template><button @click="count++">Clicked {{ count }}</button></template>\n',
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><VueIsland name="Counter" trigger="${trigger}"><button>Clicked 0</button></VueIsland></main></template>`,
  );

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

describe("an island trigger the framework does not know", () => {
  it("warns at build time, names the value and lists the accepted ones", async () => {
    const warnings = await buildWithTrigger("pointerdown");
    const warning = warnings.find((line) => line.includes("trigger"));
    expect(warning, `a trigger warning, got: ${JSON.stringify(warnings)}`).toBeTruthy();
    expect(warning).toContain('trigger="pointerdown"');
    expect(warning).toContain('"immediate"');
    expect(warning).toContain("immediate, visible, interaction, idle, page-load, manual");
  }, 180000);

  it("stays quiet for a trigger it knows", async () => {
    const warnings = await buildWithTrigger("interaction");
    expect(warnings.filter((line) => line.includes("trigger"))).toEqual([]);
  }, 180000);
});
