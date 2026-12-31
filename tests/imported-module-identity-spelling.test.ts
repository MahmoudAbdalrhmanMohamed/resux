import { describe, expect, it } from "vitest";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildProject,
  canonicalModuleIdentityPath,
  isInsideProjectRelative,
  projectRelativePath,
  resolveImportedModuleSource,
  stripExtendedLengthPrefix,
} from "resuxjs/compiler";
import { importedServerModuleKey } from "../src/compiler/importedModuleKey.js";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";

// The bundled server holds one module record per module, so the map from a compiled copy to the source it stands for has
// to answer the same key whichever spelling of the path arrives. Windows hands ids in 8.3 short names and the platform's
// native realpath answers with the long name (or an extended-length `\\?\` form); POSIX hands a symlinked app root in
// the link spelling. The inputs below are constructed rather than measured on Windows, because a runner that folds
// spellings cannot produce the short-name one on Linux.

async function buildIdentityApp(): Promise<string> {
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
  return root;
}

describe("the module-identity map, whichever spelling the id arrives in", () => {
  it("strips an extended-length prefix, and only where it is a prefix", () => {
    expect(stripExtendedLengthPrefix("\\\\?\\C:\\Users\\RUNNER~1\\Temp\\app\\shared\\counter.ts")).toBe(
      "C:\\Users\\RUNNER~1\\Temp\\app\\shared\\counter.ts",
    );
    expect(stripExtendedLengthPrefix("\\\\?\\UNC\\server\\share\\app\\shared\\counter.ts")).toBe(
      "\\\\server\\share\\app\\shared\\counter.ts",
    );
    // On POSIX those characters are a filename, so the resolution leaves them alone: nothing is stripped.
    if (path.sep === "/") {
      const literal = "\\\\?\\not-a-prefix\\counter.ts";
      const resolved = canonicalModuleIdentityPath(literal);
      expect(resolved).toContain("?");
      expect(resolved).toContain("not-a-prefix");
    }
  });

  it("resolves a repeated id from the cache without asking the filesystem again", async () => {
    const root = await buildIdentityApp();
    const copy = path.join(root, ".resux", "server", "imported", "shared", "counter.mjs");
    const outDir = canonicalModuleIdentityPath(path.join(root, ".resux"));
    const cache = new Map<string, string>();
    const first = resolveImportedModuleSource(copy, undefined, outDir, cache);
    const second = resolveImportedModuleSource(copy, undefined, outDir, cache);
    expect(first).toContain("shared/counter.ts");
    expect(second).toBe(first);
    // One entry for one id, and the answer is the same as the uncached one: the cache changes the count, not the answer.
    expect(cache.size).toBe(1);
    expect(resolveImportedModuleSource(copy, undefined, outDir)).toBe(first);
  });

  it("gives the path inside the project whatever spelling the root arrived in", async () => {
    const root = await buildIdentityApp();
    const link = `${root}-link`;
    await symlink(root, link, "dir").catch(() => {});
    const file = path.join(root, "shared", "counter.ts");
    // The two spellings of one tree, in both directions: a root spelled one way and a file the other is still the file
    // inside the project, which is what every key and every "is this in the project" answer is built from.
    expect(projectRelativePath(link, file)).toBe("shared/counter.ts");
    expect(projectRelativePath(root, path.join(link, "shared", "counter.ts"))).toBe("shared/counter.ts");
    // And for a root with one spelling the answer is byte-identical to the plain relative, which is the property the
    // rest of the build depends on: this must not change a single path for a project with no link in it.
    expect(projectRelativePath(root, file)).toBe(path.relative(root, file).split(path.sep).join("/"));
    expect(projectRelativePath(root, path.join(root, "pages", "index.vue"))).toBe("pages/index.vue");
  }, 120_000);

  it("decides containment on the normalised form, with a separator the platform cannot change", () => {
    // The value these guards see has been through normalizePath, so it is forward-slashed on every platform. A needle
    // built from path.sep never matches it on Windows, and the answer flips to "inside" for a path that left the project.
    expect(isInsideProjectRelative("shared/x.ts")).toBe(true);
    expect(isInsideProjectRelative("")).toBe(true);
    expect(isInsideProjectRelative("..")).toBe(false);
    expect(isInsideProjectRelative("../shared/x.ts")).toBe(false);
    expect(isInsideProjectRelative("../../x.ts")).toBe(false);
    // And the same answers when the value arrives with Windows separators, which is the case a needle built from
    // `path.sep` gets wrong on the platform that has them: it must not read as inside.
    expect(isInsideProjectRelative("shared\\x.ts")).toBe(true);
    expect(isInsideProjectRelative("..\\shared\\x.ts")).toBe(false);
    expect(isInsideProjectRelative("..\\..\\x.ts")).toBe(false);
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
    // The prefix is Windows-only, so on POSIX the same characters are a filename and the strip is what has to do the work.
    if (path.sep === "\\") {
      expect(importedServerModuleKey(canonicalModuleIdentityPath(`\\\\?\\${longName}`), canonicalModuleIdentityPath(outDir))).toBe(expected);
      expect(importedServerModuleKey(`\\\\?\\${longName}`, canonicalModuleIdentityPath(outDir))).toBeNull();
    } else {
      expect(importedServerModuleKey(stripExtendedLengthPrefix(`\\\\?\\${longName}`), canonicalModuleIdentityPath(outDir))).toBe(expected);
    }
    // A path that is not a copy stays one: the folding must not turn anything into a copy.
    expect(importedServerModuleKey(`${outDir}\\server\\imported\\..\\shared\\counter.mjs`, outDir)).toBeNull();
  });

  it("resolves a copy whose id is spelled through a symlinked app root", async () => {
    const root = await buildIdentityApp();
    const link = `${root}-link`;
    await symlink(root, link, "dir");
    // The copy as an id that names it through the link spelling, against an output directory in the resolved one: the
    // two spellings are one file, so the lookup has to land on the copy's source.
    const outDir = canonicalModuleIdentityPath(path.join(root, ".resux"));
    const throughLink = path.join(link, ".resux", "server", "imported", "shared", "counter.mjs");
    const throughReal = path.join(root, ".resux", "server", "imported", "shared", "counter.mjs");
    // The answer is a module id, so it comes back in the spelling the id arrived in: a copy asked about through the link
    // is the source through the link, and the same copy asked about through the target is the source through the target.
    // Returning one fixed spelling is what leaves the bundler holding two records of one file.
    expect(resolveImportedModuleSource(throughLink, undefined, outDir)).toContain("shared/counter.ts");
    expect(resolveImportedModuleSource(throughLink, undefined, outDir)).toContain(path.basename(link));
    expect(resolveImportedModuleSource(throughReal, undefined, outDir)).toContain(path.basename(root));
    expect(resolveImportedModuleSource(throughReal, undefined, outDir)).not.toContain(path.basename(link));
  }, 120_000);
});
