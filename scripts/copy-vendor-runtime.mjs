// Ships the runtime-only Vue build inside this package as a real .mjs, and points dist/vue-runtime.js at it.
//
// `vue/dist/vue.runtime.esm-bundler.js` is ESM statements in a `.js` file inside a package that does not declare
// "type": "module". A runtime that does not guess module type from syntax parses it as CommonJS, so a named import from
// it fails at instantiation with "does not provide an export named 'defineComponent'" - which is what a deployed Vercel
// function did in 1.18.0, silently, because the island renderer's error was caught and the island served empty.
//
// A `.mjs` is ESM by extension in every runtime, so this copies the file into dist/vendor and rewrites the package's own
// vue-runtime entry to re-export it. The copy is part of the build, so an artifact cannot exist without it.
//
// The existing fallback in src/compiler/vueRuntimeEntry.ts still watches for vue moving: if the file is not there, the
// build fails here rather than shipping an entry that resolves to nothing.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, "..");
const entry = path.join(repoRoot, "dist", "vue-runtime.js");
const vendorDir = path.join(repoRoot, "dist", "vendor");
const vendorFile = path.join(vendorDir, "vue-runtime.mjs");

await mkdir(vendorDir, { recursive: true });

// Both entries have the same shape: a `.js` of ESM statements inside a package that does not declare "type": "module".
// `resuxjs/vue-server-renderer` fails the same way `resuxjs/vue-runtime` did - a strict runtime answers "does not
// provide an export named 'renderToString'" - so both are vendored as .mjs.
const entries = [
  { specifier: "vue/dist/vue.runtime.esm-bundler.js", vendor: vendorFile, dist: entry, pattern: /export \* from "vue\/dist\/vue\.runtime\.esm-bundler\.js";/ },
  {
    specifier: "@vue/server-renderer/dist/server-renderer.esm-bundler.js",
    vendor: path.join(vendorDir, "vue-server-renderer.mjs"),
    dist: path.join(repoRoot, "dist", "vue-server-renderer.js"),
    pattern: /export \* from "@vue\/server-renderer\/dist\/server-renderer\.esm-bundler\.js";/,
  },
];

for (const item of entries) {
  let source;
  try {
    source = require.resolve(item.specifier);
  } catch {
    console.error(`[copy-vendor-runtime] ${item.specifier} does not resolve. The Vue build this package ships is gone; check the vue version this project installs.`);
    process.exit(1);
  }
  await copyFile(source, item.vendor);

  if (!existsSync(item.dist)) {
    console.error(`[copy-vendor-runtime] ${path.relative(repoRoot, item.dist)} is missing; the build order is wrong.`);
    process.exit(1);
  }
  const text = await readFile(item.dist, "utf8");
  const rewritten = text.replace(item.pattern, `export * from "./vendor/${path.basename(item.vendor)}";`);
  if (rewritten === text) {
    console.error(`[copy-vendor-runtime] ${path.relative(repoRoot, item.dist)} does not re-export ${item.specifier}; nothing to point at the vendored copy.`);
    process.exit(1);
  }
  await writeFile(item.dist, rewritten, "utf8");
  console.log(`[copy-vendor-runtime] ${path.relative(repoRoot, item.vendor)} <- ${path.relative(repoRoot, source)}`);
}
