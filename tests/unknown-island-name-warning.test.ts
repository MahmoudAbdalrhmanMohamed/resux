import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// An island is discovered from a file and named by the page. A name with no island behind it renders a container with
// the props on it and never mounts: the payload's island map has no module URL for it, so the browser has nothing to
// load and the island is silently absent while the build looks fine. Measured on 1.14.0 with islands/ProbeIsland.vue
// (root) and islands/vue/CounterIsland.vue: one module each in the bundles for the nested one, none for the root one,
// and the served page carried a container for both. The build now names the island it cannot resolve.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildApp(): Promise<string[]> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-unknown-island-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "unknown-island", private: true, type: "module" }));
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({ runtimeConfig: { public: { appName: "probe" } } });\n`);
  await writeFile(path.join(root, "islands", "vue", "CounterIsland.vue"), `<template><button class="counter">count</button></template>\n`);
  // The mistake the warning is for: a real component one directory too high.
  await writeFile(path.join(root, "islands", "ProbeIsland.vue"), `<template><button class="probe">probe</button></template>\n`);
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><VueIsland name="CounterIsland" /><VueIsland name="ProbeIsland" /><VueIsland name="AlsoMissing" /></main></template>\n`,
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

describe("a VueIsland whose name has no island behind it", () => {
  it("warns, names the island, and says where an island would have been found", async () => {
    const warnings = (await buildApp()).filter((warning) => warning.includes("has no island by that name"));
    expect(warnings.map((warning) => warning.replace(/\x1b\[[0-9;]*m/g, ""))).toEqual([
      expect.stringContaining('<VueIsland name="ProbeIsland">'),
      expect.stringContaining('<VueIsland name="AlsoMissing">'),
    ]);
    const [first] = warnings.map((warning) => warning.replace(/\x1b\[[0-9;]*m/g, ""));
    expect(first).toContain("islands/vue/ProbeIsland.vue");
    expect(first).toContain("never mounts");
  }, 180000);

  it("says nothing about an island that was discovered", async () => {
    const warnings = (await buildApp()).filter((warning) => warning.includes("has no island by that name"));
    // This replaces a substring check - "no warning mentions CounterIsland" - that measured a proxy: the warning now
    // names the islands that exist, so the discovered island appears in the warnings raised for the other two names.
    // The replacement is stricter, not looser: one warning per name the page got wrong, and none of them raised for a
    // name that resolved, so an extra warning for a discovered island still fails here.
    expect(warnings).toHaveLength(2);
    expect(warnings.filter((warning) => warning.includes('<VueIsland name="CounterIsland">'))).toHaveLength(0);
  }, 180000);
});
