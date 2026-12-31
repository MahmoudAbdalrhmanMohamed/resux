import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateDeploymentFiles, runResuxCli } from "../src/cli.ts";

// The Nitro deploy preset refused every app that had ever built, with "nitro.config.ts already exists. Re-run with
// --force to overwrite it." The refusal is by content, and the content differed in one line: the app's file carried the
// trace includes the framework resolves from the built server bundle, while the preset called createNitroConfig without
// resolving them and compared against `traceInclude: []`. This is measured on a real app that has actually built,
// because the whole failure is about a file that already exists on disk.

const roots: string[] = [];

beforeEach(() => {
  process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "deploy-refusal-secret-at-least-32-chars";
});

afterEach(async () => {
  process.exitCode = 0;
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function builtApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-nitro-refusal-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "nitro-refusal", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");
  // An island, because that is what puts `resuxjs/vue-runtime` and `resuxjs/vue-server-renderer` into the built server
  // bundle - and those two entries are exactly what the trace includes list carries.
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(
    path.join(root, "islands", "vue", "Counter.vue"),
    '<script setup lang="ts">\nconst count = ref(0);\n</script>\n\n<template><button @click="count++">{{ count }}</button></template>\n',
    "utf8",
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    '<template><main><VueIsland name="Counter" /></main></template>\n',
    "utf8",
  );
  // The generated nitro.config.ts imports resuxjs, and Nitro loads that file from the app root.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.resolve(import.meta.dirname, ".."), path.join(root, "node_modules", "resuxjs"), "dir");
  await runResuxCli(["build", root]);
  return root;
}

describe("the Nitro deploy preset on an app that has built", () => {
  it("writes nothing instead of refusing, because the file it would write is the file that is there", async () => {
    const root = await builtApp();
    // The precondition, asserted rather than assumed: the build put the resolved trace includes in the app's config,
    // which is the line the preset used to compare against `[]`.
    const before = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(before).toContain("vue-runtime.js");
    await expect(generateDeploymentFiles(root, "nitro", false)).resolves.toBeUndefined();
    expect(await readFile(path.join(root, "nitro.config.ts"), "utf8")).toBe(before);
  }, 240_000);

  it("still refuses when the file genuinely differs in something the framework owns", async () => {
    const root = await builtApp();
    const configFile = path.join(root, "nitro.config.ts");
    // One framework-owned value changed by hand: the refusal exists to stop the framework silently overwriting a
    // project's config, and this is the case it must keep catching.
    const edited = (await readFile(configFile, "utf8")).replace("compressPublicAssets: true", "compressPublicAssets: false");
    await writeFile(configFile, edited, "utf8");
    await expect(generateDeploymentFiles(root, "nitro", false)).rejects.toThrow(/already exists/);
  }, 240_000);
});
