// Imports the ui barrel the way a deployed Node ESM runtime does, and fails when a named export is missing.
//
// 1.18.0 shipped dist/ui/*.js with `import { defineComponent, h, ... } from "vue/dist/vue.runtime.esm-bundler.js"`.
// That file is ESM statements in a .js inside a package without "type": "module", so a runtime that does not guess
// module type from syntax parses it as CommonJS and the named import fails at instantiation:
//
//   SyntaxError: The requested module 'vue/dist/vue.runtime.esm-bundler.js' does not provide an export named 'defineComponent'
//
// A SyntaxError at instantiation cannot be caught by the caller, so the island renderer threw, the island was served as
// an empty container, and every route answered 200. Locally it never reproduced because Node's automatic ESM syntax
// detection is on by default; `--no-experimental-detect-module` is the platform's condition, reproduced deliberately.
//
//   node scripts/test-ui-runtime-esm.mjs
//
// Needs `npm run build`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
// Names the barrel itself exports. The failure this guards against is an instantiation error, so the import
// succeeding is the assertion; these keep a barrel that exports nothing from passing.
const required = ["ResuxButton", "RxButton", "ResuxInput", "RxInput"];

if (!existsSync(path.join(repoRoot, "dist", "ui", "index.js"))) {
  console.error("[ui-runtime-esm] missing dist/ui/index.js. Run `npm run build` first.");
  process.exit(2);
}

const probe = `import * as ui from ${JSON.stringify(path.join(repoRoot, "dist", "ui", "index.js"))};
import * as renderer from ${JSON.stringify(path.join(repoRoot, "dist", "vue-server-renderer.js"))};
if (typeof renderer.renderToString !== "function") {
  console.error("[ui-runtime-esm] resuxjs/vue-server-renderer does not provide renderToString");
  process.exit(1);
}
const required = ${JSON.stringify(required)};
const missing = required.filter((name) => typeof ui[name] === "undefined");
if (missing.length) {
  console.error("[ui-runtime-esm] the ui barrel does not provide: " + missing.join(", "));
  process.exit(1);
}
console.log("[ui-runtime-esm] ok: " + required.length + " named exports present");`;

const result = spawnSync(process.execPath, ["--no-experimental-detect-module", "--input-type=module", "-e", probe], {
  cwd: repoRoot,
  encoding: "utf8",
});
const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
console.log(output);
if (result.status !== 0) {
  console.error("[ui-runtime-esm] FAIL: the ui barrel does not load with named exports when the runtime does not guess module type.");
  process.exit(1);
}
