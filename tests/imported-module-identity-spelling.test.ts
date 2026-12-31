import { describe, expect, it } from "vitest";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProject, canonicalModuleIdentityPath, resolveImportedModuleSource } from "resuxjs/compiler";
import { importedServerModuleKey } from "../src/compiler/importedModuleKey.js";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";

// The bundled server holds one module record per module, so the map from a compiled copy to the source it stands for has
// to answer the same key whichever spelling of the path arrives. Windows hands ids in 8.3 short names and the platform's
// native realpath answers with the long name (or an extended-length `\\?\` form); POSIX hands a symlinked app root in
// the link spelling. The inputs below are constructed rather than measured on Windows, because a runner that folds
// spellings cannot produce the short-name one on Linux.

describe("the module-identity map, whichever spelling the id arrives in", () => {
  it("strips an extended-length prefix from a resolved path", () => {
    expect(canonicalModuleIdentityPath("\\\\?\\C:\\Users\\RUNNER~1\\Temp\\app\\shared\\counter.ts")).toBe(
      "C:/Users/RUNNER~1/Temp/app/shared/counter.ts",
    );
    expect(canonicalModuleIdentityPath("\\\\?\\UNC\\server\\share\\app\\shared\\counter.ts")).toBe(
      "//server/share/app/shared/counter.ts",
    );
  });

  it("keys one copy the same from a short name and from a long name", () => {
    const outDir = "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\resux-app\\.resux";
    const longName = `${outDir}\\server\\imported\\shared\\counter.mjs`;
    const shortName = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\resux-app\\.resux\\server\\imported\\shared\\counter.mjs";
    const expected = "server/imported/shared/counter.mjs";
    expect(importedServerModuleKey(shortName, outDir)).toBe(expected);
    expect(importedServerModuleKey(longName, outDir)).toBe(expected);
    // The plugin resolves the id before it asks, so an extended-length id reaches the map in the bare form; unresolved it
    // is not a key at all, which is why the resolution has to happen on this side of the lookup and not only at the store.
    expect(importedServerModuleKey(canonicalModuleIdentityPath(`\\\\?\\${longName}`), canonicalModuleIdentityPath(outDir))).toBe(expected);
    expect(importedServerModuleKey(`\\\\?\\${longName}`, canonicalModuleIdentityPath(outDir))).toBeNull();
    // A path that is not a copy stays one: the folding must not turn anything into a copy.
    expect(importedServerModuleKey(`${outDir}\\server\\imported\\..\\shared\\counter.mjs`, outDir)).toBeNull();
  });

  it("resolves a copy whose id is spelled through a symlinked app root", async () => {
    const root = path.join(os.tmpdir(), `resux-identity-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "shared"), { recursive: true });
    await writeFile(path.join(root, "shared", "counter.ts"), `export const state = { depth: 0 };\n`);
    await writeFile(
      path.join(root, "pages", "index.vue"),
      `<script setup lang="ts">\nimport { state } from "../shared/counter";\nstate.depth = 1;\n</script>\n\n<template><main>{{ state.depth }}</main></template>\n`,
    );
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
    await linkFrameworkIntoAppRoot(root);
    await buildProject(root);

    const link = `${root}-link`;
    await symlink(root, link, "dir");
    // The copy as an id that names it through the link spelling, against an output directory in the resolved one: the
    // two spellings are one file, so the lookup has to land on the copy's source.
    const id = path.join(link, ".resux", "server", "imported", "shared", "counter.mjs");
    const outDir = canonicalModuleIdentityPath(path.join(root, ".resux"));
    expect(resolveImportedModuleSource(id, undefined, outDir)).toContain("shared/counter.ts");
  }, 120_000);
});
