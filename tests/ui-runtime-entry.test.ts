import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The ui package imports Vue from a runtime-only build. What the specifier has to satisfy is not "it names this path" but
// "a deployed Node runtime can parse it", so the ui modules name the package's own subpath:
//
//   import { defineComponent, h, ... } from "resuxjs/vue-runtime";
//
// `resuxjs/vue-runtime` resolves to dist/vue-runtime.js, which carries Vue's runtime-only build inlined and is ESM by
// this package's own "type": "module", so the named exports come from the file the runtime parses in every runtime.
//
// Three other shapes are wrong here, and all three have shipped.
//
// A deep .js path inside vue or @vue/* - "vue/dist/vue.runtime.esm-bundler.js",
// "@vue/server-renderer/dist/server-renderer.esm-bundler.js" - is ESM syntax in a .js file inside a package that does not
// declare "type": "module". A runtime that does not guess module type from syntax, which a deployed Vercel function does
// not, parses it as CommonJS and the named import fails at instantiation: "does not provide an export named
// 'defineComponent'". Locally it never reproduced because syntax detection is on by default, so the artifact gate passed
// on an artifact the platform could not run. 1.18.0 shipped two specifiers of exactly that shape, one for vue and one for
// @vue/server-renderer, which is why the case below tests the class rather than either string.
//
// "vue" resolves through an exports map whose `node` answer is the full CommonJS build, which requires @vue/compiler-dom
// at load - the deploy strips that as build-only, so an island that loaded resuxjs/ui failed to render on the server and
// was served client-only.
//
// "../vue-runtime.js" is correct at runtime but expensive in the browser: that module is `export * from` the deep path, so
// a bundler cannot see its exports, tsdown emits `import { vue_runtime_exports } from "../vue-runtime.js"`, and a namespace
// import pulls the whole runtime into the client graph instead of the part the components use. Measured on the fixture
// this repo builds in CI (tests/apps/vercel-island-artifact): 99,567 B gzip of client output with named imports from the
// deep path, and 19,813 B more with the namespace, so the spelling costs that much to anyone using a ui component. The
// package subpath keeps named imports a bundler can see - 99,399 B gzip for the same fixture - and the absolute figure
// moves by a few hundred bytes between machines with the gzip build, which is why the budget carries headroom rather than
// a byte-exact number.
//
// This runs against the built package, so `npm run build` has to have run first - the same requirement the artifact
// checks carry.
const uiDir = path.resolve(import.meta.dirname, "..", "dist", "ui");
const RUNTIME_SUBPATH = "resuxjs/vue-runtime";
// A path inside one of the Vue packages: the shape a deployed runtime refuses, whatever the file is called.
const DEEP_VUE_PATH = /^(?:vue|@vue\/[^/]+)\/.+\.js$/;
// `from "x"`, `import "x"` and `import("x")`, which is every way a built file can name a module.
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

describe("the built ui modules import the runtime-only Vue build", () => {
  it("names a specifier a deployed runtime can parse, and never the full build or a deep .js path", async () => {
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
      const specifiers = [...source.matchAll(SPECIFIER)].map((match) => match[1]);
      const runtimeSpecifiers = specifiers.filter(
        (specifier) =>
          specifier === RUNTIME_SUBPATH ||
          specifier === "vue" ||
          specifier === "../vue-runtime.js" ||
          specifier.startsWith("vue/") ||
          specifier.startsWith("@vue/"),
      );
      if (runtimeSpecifiers.length === 0) continue;
      inspected += 1;
      for (const specifier of new Set(runtimeSpecifiers)) {
        if (specifier === RUNTIME_SUBPATH) continue;
        if (DEEP_VUE_PATH.test(specifier)) {
          offenders.push(
            `${file} imports ${specifier}, a .js file inside a package that does not declare "type": "module", so a runtime that does not guess module type from syntax fails the named import at instantiation`,
          );
        } else if (specifier === "vue") {
          offenders.push(`${file} imports "vue", whose node answer is the full build that requires @vue/compiler-dom`);
        } else if (specifier === "../vue-runtime.js") {
          offenders.push(
            `${file} imports "../vue-runtime.js", an export-* module that becomes a namespace import and costs 19,813 B gzip of client output`,
          );
        } else {
          offenders.push(`${file} imports ${specifier}, which is not the ${RUNTIME_SUBPATH} subpath`);
        }
      }
    }
    expect(inspected, "no file in dist/ui imports the runtime at all, so nothing above was checked").toBeGreaterThan(0);
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("has the entry importing the runtime by its package subpath", async () => {
    const entry = await readFile(path.join(uiDir, "index.js"), "utf8");
    expect(entry).toMatch(/from\s+["']resuxjs\/vue-runtime["']/);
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
