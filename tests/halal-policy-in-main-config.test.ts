import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProject } from "resuxjs/compiler";

// Why this exists: the framework used to warn that `halalAI` and `projectType` in resux.config.ts were read from
// resux.halal.config.ts instead and that a policy set here was ignored. It was not ignored. `loadProjectPolicy` merges
// both keys from the main config into the policy, and the build folds that policy into the config it ships, so a
// project told its working config was a dead end had been told the wrong thing about its own site. These tests hold the
// two ends together: the keys resolve without a warning, and the policy they carry reaches the file a deployment reads.
describe("a halal policy set in the main config", () => {
  it("reaches the config the build ships", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-main-config-"));
    try {
      await mkdir(path.join(root, "pages"), { recursive: true });
      await writeFile(
        path.join(root, "pages", "index.vue"),
        `<template><main><h1>Home</h1></main></template>\n`,
        "utf8",
      );
      await writeFile(
        path.join(root, "resux.config.ts"),
        `export default {\n  halalAI: { runtimeScanMaxCharacters: 2_000_000 },\n  projectType: "ecommerce",\n};\n`,
        "utf8",
      );

      const warnings: string[] = [];
      const original = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(" "));
      };
      try {
        await buildProject(root);
      } finally {
        console.warn = original;
      }

      expect(warnings.filter((line) => /halalAI|projectType/.test(line))).toEqual([]);

      const shipped = await readFile(path.join(root, ".resux", "server", "config.mjs"), "utf8");
      expect(shipped).toContain('"runtimeScanMaxCharacters": 2000000');
      expect(shipped).toMatch(/"projectType":\s*"ecommerce"/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
