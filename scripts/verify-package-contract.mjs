import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const createPackageRoot = resolve(root, "packages/create-resuxjs");

/** Reads and parses a JSON file relative to the repository root. */
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), "utf8"));

/** Fails package verification with a consistently prefixed error. */
const fail = (message) => {
  throw new Error(`[package-contract] ${message}`);
};

/** Returns whether a resolved target stays inside its package root. */
const isContainedPath = (packageRoot, targetPath) => {
  const pathFromRoot = relative(packageRoot, targetPath);
  return Boolean(pathFromRoot)
    && pathFromRoot !== ".."
    && !pathFromRoot.startsWith(`..${sep}`)
    && !isAbsolute(pathFromRoot);
};

/**
 * Verifies a package export or binary target is relative, contained, present,
 * and resolves to a regular file.
 */
const verifyFileTarget = async ({ packageRoot, target, kind, label }) => {
  if (typeof target !== "string" || target.length === 0) {
    fail(`${label} has an invalid ${kind} target`);
  }
  if (target.includes("\0")) {
    fail(`${label} ${kind} target contains a null byte: ${target}`);
  }
  if (kind === "export" && !target.startsWith("./")) {
    fail(`${label} export target must start with ./: ${target}`);
  }
  if (isAbsolute(target) || win32.isAbsolute(target)) {
    fail(`${label} ${kind} target must be package-relative: ${target}`);
  }

  // Normalize separators before containment checks so Windows-style traversal
  // cannot be interpreted as an in-package filename on POSIX runners.
  const normalizedTarget = target.replaceAll("\\", "/");
  const targetPath = resolve(packageRoot, normalizedTarget);
  if (!isContainedPath(packageRoot, targetPath)) {
    fail(`${label} ${kind} target escapes the package root: ${target}`);
  }

  let targetStat;
  try {
    targetStat = await stat(targetPath);
  } catch {
    fail(`${label} ${kind} target is missing: ${target}`);
  }
  if (!targetStat.isFile()) {
    fail(`${label} ${kind} target must resolve to a regular file: ${target}`);
  }
};

/** Recursively collects every file target declared in package exports. */
const collectExportTargets = (value, targets = []) => {
  if (typeof value === "string") {
    targets.push(value);
    return targets;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectExportTargets(entry, targets);
    return targets;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) collectExportTargets(entry, targets);
  }
  return targets;
};

/** Normalizes string or object-form package bin declarations into entries. */
const collectBinTargets = (bin, packageName) => {
  if (typeof bin === "string") {
    return [[packageName, bin]];
  }
  if (!bin || typeof bin !== "object" || Array.isArray(bin)) {
    fail(`${packageName} must declare a valid bin target`);
  }
  return Object.entries(bin);
};

const pkg = await readJson("package.json");
const lock = await readJson("package-lock.json");
const createPkg = await readJson("packages/create-resuxjs/package.json");

if (pkg.name !== "resuxjs") fail(`expected package name resuxjs, got ${pkg.name}`);
if (pkg.private) fail("resuxjs must not be private");
if (/\bexperimental\b/i.test(pkg.description ?? "")) {
  fail("package description still marks the framework as experimental");
}
if (pkg.engines?.node !== ">=22.19.0") {
  fail(`unexpected Node engine: ${pkg.engines?.node ?? "missing"}`);
}

if (lock.name !== pkg.name || lock.version !== pkg.version) {
  fail("package-lock root metadata is out of sync with package.json");
}
if (lock.packages?.[""]?.name !== pkg.name || lock.packages?.[""]?.version !== pkg.version) {
  fail("package-lock packages[''] metadata is out of sync with package.json");
}

if (createPkg.name !== "create-resuxjs") fail("create package name must be create-resuxjs");
if (createPkg.private) fail("create-resuxjs must not be private");
if (createPkg.version !== pkg.version) {
  fail(`create-resuxjs ${createPkg.version} does not match resuxjs ${pkg.version}`);
}
if (createPkg.dependencies?.resuxjs !== `^${pkg.version}`) {
  fail(`create-resuxjs must depend on resuxjs ^${pkg.version}`);
}

// JSON keeps the last of two identical keys, so a duplicated script silently replaces the other one: a gate can vanish
// while the file still parses and still looks right. The parser cannot see that, so read the raw text. This covers
// duplicate script names and nothing else.
const rawPackage = await readFile(resolve(root, "package.json"), "utf8");
const packageLines = rawPackage.split("\n");
const scriptsStart = packageLines.findIndex((line) => /^\s*"scripts"\s*:\s*\{/.test(line));
if (scriptsStart === -1) fail("package.json has no scripts object");
const scriptNames = [];
let scriptsClosed = false;
for (let index = scriptsStart + 1; index < packageLines.length; index += 1) {
  const line = packageLines[index];
  if (/^\s*\}/.test(line)) {
    scriptsClosed = true;
    break;
  }
  const declared = /^\s*"([^"]+)"\s*:/.exec(line);
  if (declared) scriptNames.push(declared[1]);
}
if (!scriptsClosed) fail("package.json scripts object is not closed");
if (scriptNames.length === 0) fail("package.json scripts object declares no scripts");
const duplicatedScripts = scriptNames.filter((name, index) => scriptNames.indexOf(name) !== index);
if (duplicatedScripts.length > 0) {
  fail(`package.json declares ${[...new Set(duplicatedScripts)].join(", ")} more than once in scripts`);
}

const expectedFiles = ["dist", "templates", "README.md"];
for (const entry of expectedFiles) {
  if (!pkg.files?.includes(entry)) fail(`package files[] must include ${entry}`);
}

for (const [command, target] of collectBinTargets(pkg.bin, pkg.name)) {
  await verifyFileTarget({
    packageRoot: root,
    target,
    kind: "bin",
    label: `${pkg.name} bin ${command}`,
  });
}

for (const target of collectExportTargets(pkg.exports)) {
  await verifyFileTarget({
    packageRoot: root,
    target,
    kind: "export",
    label: pkg.name,
  });
}

for (const [command, target] of collectBinTargets(createPkg.bin, createPkg.name)) {
  await verifyFileTarget({
    packageRoot: createPackageRoot,
    target,
    kind: "bin",
    label: `${createPkg.name} bin ${command}`,
  });
}

// The published `./compiler` entry is not src/compiler/index.ts: scripts/prepare-compiler-entry.mjs installs the built
// adapter over dist/compiler/index.* after tsdown. Nothing else reads the built entry, so a re-export dropped from the
// adapter, or the preparation step silently not running, would publish as a missing public API while every test stayed
// green (the unit suite resolves resuxjs/compiler to the adapter source, not to the artifact). Both checks below need
// the built package, which is why they live in this build-backed step instead of the unit suite.
const compilerEntry = await import(pathToFileURL(resolve(root, "dist/compiler/index.js")).href);
for (const name of ["normalizeResuxDirectiveSyntax", "normalizeResuxSfcSource"]) {
  if (typeof compilerEntry[name] !== "function") {
    fail(`dist/compiler/index.js does not export ${name}; the published compiler entry must keep every export it shipped`);
  }
}
const [compilerEntryDeclaration, compilerAdapterDeclaration] = await Promise.all([
  readFile(resolve(root, "dist/compiler/index.d.ts"), "utf8"),
  readFile(resolve(root, "dist/compiler/adapter.d.ts"), "utf8"),
]);
if (compilerEntryDeclaration !== compilerAdapterDeclaration) {
  fail("dist/compiler/index.d.ts does not match adapter.d.ts: the entry preparation step did not run, or installed a different adapter");
}

console.log(`[package-contract] verified resuxjs@${pkg.version} and create-resuxjs@${createPkg.version}`);
