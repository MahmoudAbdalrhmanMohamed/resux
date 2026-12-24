// Inlines the runtime-only Vue builds into this package's own entry files, so a named import from them survives a
// runtime that does not guess module type from syntax.
//
// `vue/dist/vue.runtime.esm-bundler.js` is ESM statements in a `.js` file inside a package that does not declare
// "type": "module". A runtime that does not guess module type from syntax parses it as CommonJS, so a named import from
// it fails at instantiation with "does not provide an export named 'defineComponent'" - which is what a deployed Vercel
// function did in 1.18.0, silently, because the island renderer's error was caught and the island served empty.
//
// This package declares "type": "module", so `dist/vue-runtime.js` and `dist/vue-server-renderer.js` are ESM by package
// type in every runtime. Writing Vue's own file content there means the named exports come from the file the runtime
// parses. A copy beside the entry would be reached by a relative import inside the package, and a linked install puts
// that file's real path outside the app root, which the Halal inlining guard refuses - correctly, since it will not
// inline a module the content scan never read. Inlined, there is no such import to follow.
//
// The build fails here when the Vue file does not resolve, when the entry the build should replace is missing, or when
// the file it wrote is not there afterwards. The existing fallback in src/compiler/vueRuntimeEntry.ts still watches for
// vue moving.
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, "..");

// Both entries have the same shape: a `.js` of ESM statements inside a package that does not declare "type": "module".
// `resuxjs/vue-server-renderer` failed the same way `resuxjs/vue-runtime` did - a strict runtime answers "does not
// provide an export named 'renderToString'" - so both are inlined.
const entries = [
  { specifier: "vue/dist/vue.runtime.esm-bundler.js", dist: "dist/vue-runtime.js" },
  { specifier: "@vue/server-renderer/dist/server-renderer.esm-bundler.js", dist: "dist/vue-server-renderer.js" },
];

for (const item of entries) {
  const target = path.join(repoRoot, item.dist);
  let source;
  try {
    source = require.resolve(item.specifier);
  } catch {
    console.error(`[copy-vendor-runtime] ${item.specifier} does not resolve. The Vue build this package ships is gone; check the vue version this project installs.`);
    process.exit(1);
  }
  if (!existsSync(target)) {
    console.error(`[copy-vendor-runtime] ${item.dist} is missing; the build order is wrong.`);
    process.exit(1);
  }
  const content = await readFile(source, "utf8");
  await writeFile(target, content, "utf8");
  // The map the bundler wrote describes the stub this file used to be, and nothing names it any more.
  await rm(`${target}.map`, { force: true });
  if (!existsSync(target)) {
    console.error(`[copy-vendor-runtime] ${item.dist} was not written.`);
    process.exit(1);
  }
  console.log(`[copy-vendor-runtime] ${item.dist} <- ${path.relative(repoRoot, source)} (${Buffer.byteLength(content)} B)`);
}
