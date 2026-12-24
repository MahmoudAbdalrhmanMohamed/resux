// Imports every runtime export target this package publishes, the way a deployed Node ESM runtime does, and fails when
// one of them cannot be loaded.
//
// 1.18.0 shipped three entries that a runtime without ESM syntax detection could not load: dist/ui/index.js imported a
// deep .js path inside vue, which that runtime parses as CommonJS, so the named import failed at instantiation with
// "does not provide an export named 'defineComponent'"; and dist/vue-runtime.js and dist/vue-server-renderer.js failed
// with ERR_REQUIRE_CYCLE_MODULE for the same reason one level down. A deployed Vercel function is such a runtime: the
// island renderer threw, the island was served as an empty container, and every route answered 200 with nothing to read.
// Locally none of it reproduced, because Node's automatic ESM syntax detection is on by default, so the artifact gate
// passed on an artifact the platform could not run.
//
// The target list is derived from package.json's exports map, so a new export cannot ship unprobed. Probing follows the
// whole import graph, including inside dependencies, which is what a static rule about specifier shapes cannot do:
// @vue/compiler-sfc resolves to a .js in a package that does not declare "type": "module" and is real CommonJS, so a
// path-shape rule would flag it while a probe passes it.
//
//   node scripts/test-runtime-export-esm.mjs                      # the built package in this repo
//   node scripts/test-runtime-export-esm.mjs --package <dir>      # an installed copy, e.g. from the registry
//
// Needs `npm run build`.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const packageFlag = argv.indexOf("--package");
const root = path.resolve(packageFlag >= 0 ? argv[packageFlag + 1] : path.resolve(import.meta.dirname, ".."));
const label = path.basename(root) === "resuxjs" && root.includes("node_modules") ? root : path.basename(root);

const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

// Every string in the exports map that names a runtime file. Declaration files are not runtime modules: importing a
// .d.ts is a TypeScript resolution concern, not something a deployed runtime loads.
const targets = new Map();
function collect(specifier, value) {
  if (typeof value === "string") {
    if (!value.endsWith(".d.ts") && value !== "./package.json") targets.set(value, specifier);
    return;
  }
  if (value && typeof value === "object") for (const entry of Object.values(value)) collect(specifier, entry);
}
for (const [specifier, value] of Object.entries(manifest.exports ?? {})) {
  if (specifier === "./package.json") continue;
  collect(specifier, value);
}

if (targets.size === 0) {
  console.error(`[runtime-export-esm] ${label}: the exports map names no runtime target. This check would pass on nothing.`);
  process.exit(2);
}

// A missing dist is a build that did not run, not thirty broken exports: say which one it is.
if (!existsSync(path.join(root, "dist"))) {
  console.error(`[runtime-export-esm] ${label}: no dist directory. Run \`npm run build\` first.`);
  process.exit(2);
}

let failures = 0;
for (const [target, specifier] of [...targets].sort((a, b) => a[0].localeCompare(b[0]))) {
  const file = path.join(root, target.replace(/^\.\//, ""));
  if (!existsSync(file)) {
    failures += 1;
    console.error(`FAIL ${specifier} -> ${target}: the exports map names a file that is not there`);
    continue;
  }
  // A child per target: one failing import must not stop the walk, and a runtime that cannot parse a module has to be
  // the one that says so.
  const probe = `await import(${JSON.stringify(pathToFileURL(file).href)});`;
  const result = spawnSync(process.execPath, ["--no-experimental-detect-module", "--input-type=module", "-e", probe], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status === 0) {
    console.log(`ok   ${specifier} -> ${target}`);
    continue;
  }
  failures += 1;
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.split("\n").map((line) => line.trim()).filter(Boolean);
  const error = output.find((line) => /^[A-Za-z]*Error\b|^Error\b/.test(line)) ?? output[0] ?? "no output";
  console.error(`FAIL ${specifier} -> ${target}: ${error}`);
}

if (failures > 0) {
  console.error(`[runtime-export-esm] ${failures} of ${targets.size} runtime export targets do not load when the runtime does not guess module type (${label}).`);
  process.exit(1);
}
console.log(`[runtime-export-esm] ok: ${targets.size} runtime export targets load under --no-experimental-detect-module (${label})`);
