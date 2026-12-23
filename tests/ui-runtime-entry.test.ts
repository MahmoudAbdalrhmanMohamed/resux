import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The ui package imports Vue from the runtime-only build, named by its path:
//
//   import { defineComponent, h, ... } from "vue/dist/vue.runtime.esm-bundler.js";
//
// Two other spellings are wrong here, and both were shipped at some point.
//
// "vue" resolves through an exports map whose `node` answer is the full CommonJS build, which requires
// @vue/compiler-dom at load - the deploy strips that as build-only, so an island that loaded resuxjs/ui failed to
// render on the server and was served client-only.
//
// "../vue-runtime.js" is correct at runtime but expensive in the browser: that module is `export * from` the deep path,
// so a bundler cannot see its exports, tsdown emits `import { vue_runtime_exports } from "../vue-runtime.js"`, and a
// namespace import pulls the whole runtime into the client graph instead of the part the components use. Measured on the
// fixture this repo builds in CI (tests/apps/vercel-island-artifact): 99,567 B gzip of client output with named imports
// from the deep path, and 19,813 B more with the namespace, so the spelling costs that much to anyone using a ui
// component. The absolute figure moves by a few hundred bytes between machines with the gzip build, which is why the
// budget carries headroom rather than a byte-exact number.
//
// This runs against the built package, so `npm run build` has to have run first - the same requirement the artifact
// checks carry.
const uiDir = path.resolve(import.meta.dirname, "..", "dist", "ui");
const RUNTIME_PATH = "vue/dist/vue.runtime.esm-bundler.js";

describe("the built ui modules import the runtime-only Vue build", () => {
  it("names the deep path and never the package entry", async () => {
    const files = (await readdir(uiDir)).filter((name) => name.endsWith(".js"));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    // A floor on the work, not only on the verdict: with every vue specifier stripped from both files this suite reported
    // two passes, so an empty scan would read as green. The entry has to import the runtime, and that is the one file
    // whose import this can name outright.
    let inspected = 0;
    for (const file of files) {
      const source = await readFile(path.join(uiDir, file), "utf8");
      // A file that does not import Vue at all is correct as it stands: nothing here demands an import a component
      // does not use.
      const specifiers = [...source.matchAll(/from\s+["'](vue(?:\/[^"']*)?|\.\.\/vue-runtime\.js)["']/g)].map((match) => match[1]);
      if (specifiers.length === 0) continue;
      inspected += 1;
      for (const specifier of new Set(specifiers)) {
        if (specifier === RUNTIME_PATH) continue;
        if (specifier === "vue") {
          offenders.push(`${file} imports "vue", whose node answer is the full build that requires @vue/compiler-dom`);
        } else if (specifier === "../vue-runtime.js") {
          offenders.push(`${file} imports "../vue-runtime.js", an export-* module that becomes a namespace import and costs 19,813 B gzip of client output`);
        } else {
          offenders.push(`${file} imports ${specifier}, which is not ${RUNTIME_PATH}`);
        }
      }
    }
    expect(inspected, "no file in dist/ui imports the runtime at all, so nothing above was checked").toBeGreaterThan(0);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("has the entry importing the runtime by its deep path", async () => {
    const entry = await readFile(path.join(uiDir, "index.js"), "utf8");
    expect(entry).toContain(RUNTIME_PATH);
  });

  it("never falls back to a namespace import of the runtime", async () => {
    const files = (await readdir(uiDir)).filter((name) => name.endsWith(".js"));
    const offenders: string[] = [];
    for (const file of files) {
      const source = await readFile(path.join(uiDir, file), "utf8");
      if (/\bimport\s+\*\s+as\b/.test(source)) offenders.push(`${file} uses a namespace import`);
      if (/\bvue_runtime_exports\b/.test(source)) {
        offenders.push(`${file} reads the runtime through a namespace binding, so the whole runtime ships`);
      }
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});
