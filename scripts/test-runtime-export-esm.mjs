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
// Importing a target by its path proves the file loads. It does not prove that the specifier a user writes -
// `resuxjs/ui` - resolves to that file, and a map pointing at a loadable but wrong file passes both the path probe and
// the package contract, which locks names and not paths. So when the package sits under a node_modules, the script also
// imports each specifier by name from the project that holds it and requires the resolution to equal the file the map
// names under `import`, plus every name public-api.json lists for that key to be in the namespace. Node matches
// conditions in the object's own order, so a map that lists another condition before `import` and resolves elsewhere
// goes red here: the resolution a user's `import` takes is the one this check pins, and the map's order is what has to
// agree with it.
//
//   node scripts/test-runtime-export-esm.mjs                      # the built package in this repo
//   node scripts/test-runtime-export-esm.mjs --package <dir>      # an installed copy, e.g. from the registry
//
// Needs `npm run build`.
import { existsSync, realpathSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const packageFlag = argv.indexOf("--package");
const root = path.resolve(packageFlag >= 0 ? argv[packageFlag + 1] : path.resolve(import.meta.dirname, ".."));
const label = path.basename(root) === "resuxjs" && root.includes("node_modules") ? root : path.basename(root);

const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

// Every string in the exports map that names a runtime file. Declaration files are not runtime modules: importing a
// .d.ts is a TypeScript resolution concern, not something a deployed runtime loads.
const targets = new Map();
const filesBySpecifier = new Map();
function collect(specifier, value, condition = "default") {
  if (typeof value === "string") {
    if (!value.endsWith(".d.ts") && value !== "./package.json") {
      targets.set(value, specifier);
      const named = filesBySpecifier.get(specifier) ?? [];
      if (!named.some((item) => item.file === value)) named.push({ file: value, condition });
      filesBySpecifier.set(specifier, named);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) collect(specifier, entry, key);
  }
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
const split = [...filesBySpecifier].filter(([, files]) => files.length > 1);
const splitNote = split.length
  ? `; ${split.map(([specifier, files]) => `${specifier} names ${files.length} (${files.map((item) => item.condition).join(", ")})`).join("; ")}`
  : "";
console.log(`[runtime-export-esm] ${filesBySpecifier.size} export keys name ${targets.size} runtime files${splitNote}. The path probe covers every file; the specifier check covers the one \`import\` resolves to.`);

// Importing a target by its path proves the file loads. It does not prove that `resuxjs/<entry>` - what a user
// actually writes - resolves to that file. A map pointing at a loadable but wrong file passes the loop above and the
// package contract both. So when the package sits in a node_modules, stand in that project and import each specifier
// by name: it has to resolve to the file the map names, and it has to carry the names the public API contract lists.
function consumerRootOf(packageRoot) {
  const parts = packageRoot.split(path.sep);
  const index = parts.lastIndexOf("node_modules");
  if (index <= 0) return undefined;
  return parts.slice(0, index).join(path.sep) || path.sep;
}

const consumerRoot = consumerRootOf(root);
if (!consumerRoot) {
  // Same shape as the ok line, so a log grepped for it cannot read as though the specifier half ran: it did not.
  console.log(`[runtime-export-esm] skipped: ${label} is not installed under a node_modules, so the specifier half of this check did not run.`);
  process.exit(0);
}

const contractPath = path.join(path.resolve(import.meta.dirname, ".."), "public-api.json");
const contract = existsSync(contractPath) ? JSON.parse(await readFile(contractPath, "utf8")) : undefined;
const keys = Object.keys(manifest.exports ?? {}).filter((key) => key !== "./package.json");
const specifierOf = (key) => (key === "." ? manifest.name : `${manifest.name}/${key.replace(/^\.\//, "")}`);

const probeFile = path.join(consumerRoot, `__resux-specifiers-${process.pid}.mjs`);
const probeLines = keys.map((key) => {
  const specifier = specifierOf(key);
  return `try { const module = await import(${JSON.stringify(specifier)}); out[${JSON.stringify(key)}] = { resolved: import.meta.resolve(${JSON.stringify(specifier)}), names: Object.keys(module) }; } catch (error) { out[${JSON.stringify(key)}] = { error: String((error && error.message) || error) }; }`;
});
await writeFile(probeFile, `const out = {};\n${probeLines.join("\n")}\nprocess.stdout.write(JSON.stringify(out));\n`, "utf8");
const specifierRun = spawnSync(process.execPath, ["--no-experimental-detect-module", probeFile], {
  cwd: consumerRoot,
  encoding: "utf8",
});
await rm(probeFile, { force: true });
if (specifierRun.status !== 0) {
  console.error(`[runtime-export-esm] the specifier probe did not run: ${(specifierRun.stderr ?? "").trim().split("\n")[0] ?? "no output"}`);
  process.exit(1);
}
const resolvedBySpecifier = JSON.parse(specifierRun.stdout);

const realpathOr = (file) => {
  try { return realpathSync(file); } catch { return file; }
};
const declaredTarget = (key) => {
  const declared = manifest.exports[key];
  if (typeof declared === "string") return declared;
  // The condition a user's import takes. `import` first, then `default`, then whatever else names a file.
  const order = [declared.import, declared.default, declared.node, ...Object.values(declared)];
  return order.find((value) => typeof value === "string" && !value.endsWith(".d.ts"));
};

let specifierFailures = 0;
for (const key of keys) {
  const specifier = specifierOf(key);
  const result = resolvedBySpecifier[key] ?? {};
  const target = declaredTarget(key);
  if (result.error) {
    specifierFailures += 1;
    console.error(`FAIL ${specifier} -> ${target}: importing the specifier threw: ${String(result.error).split("\n")[0]}`);
    continue;
  }
  // import.meta.resolve returns a URL, and a URL's pathname is percent-encoded: a project under a path with a space, or
  // Windows' /C:/... form, compares unequal to the file on disk and would red every specifier for a reason that is in
  // this comparison and not in the package. fileURLToPath gives the path back decoded.
  const resolvedFile = result.resolved ? fileURLToPath(result.resolved) : "";
  const mapFile = path.join(root, String(target).replace(/^\.\//, ""));
  if (realpathOr(resolvedFile) !== realpathOr(mapFile)) {
    specifierFailures += 1;
    console.error(`FAIL ${specifier} -> resolves to ${path.relative(root, resolvedFile)}, the map names ${target}`);
    continue;
  }
  const expected = [...((contract?.entries ?? {})[key]?.public ?? []), ...((contract?.entries ?? {})[key]?.internal ?? [])];
  const names = new Set(result.names ?? []);
  const missing = expected.filter((name) => !names.has(name));
  if (missing.length > 0) {
    specifierFailures += 1;
    console.error(`FAIL ${specifier} -> resolves to the file the map names but does not export ${missing.length} name(s) the contract lists: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""}`);
    continue;
  }
  console.log(`ok   ${specifier} -> ${target} (${names.size} exports${expected.length ? `, all ${expected.length} contract names present` : ""})`);
}

if (specifierFailures > 0) {
  console.error(`[runtime-export-esm] ${specifierFailures} of ${keys.length} export specifiers do not resolve to the file the map names with the names the contract lists (${label}).`);
  process.exit(1);
}
console.log(`[runtime-export-esm] ok: ${keys.length} export specifiers resolve to the file the map names, with every contract name present (${label})`);

