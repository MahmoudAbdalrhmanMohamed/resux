import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import { transform } from "esbuild";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const budgetPath = path.join(rootDir, "runtime-size-budget.json");
const perfBudgetPath = path.join(rootDir, "perf-budgets.json");

/**
 * Where a user's page actually gets the runtime from: `resux build` hands `.resux/client` to Nitro as a public asset at
 * `/__resux`, and Nitro copies it into the deployed public tree with `compressPublicAssets` writing a `.br` and a `.gz`
 * beside every compressible file. So the browser asks for `/__resux/chunks/runtime-client-<hash>.mjs` and receives the
 * `.br` copy (or the `.gz`, or the file itself if it accepts no encoding) out of `.output/public/__resux/chunks/`. That
 * deploy copy is the file to measure. It is not `.resux/client/chunks/`, which is the build's staging copy, and it is
 * not a re-minification of the runtime source string, which is the same species of mistake as budgeting the source: a
 * measurement of something nobody downloads.
 */
const SHIPPED_CHUNK_DIR = path.join(".output", "public", "__resux", "chunks");

/** A measurement that could not be taken, as opposed to a budget that was exceeded: reported as a sentence, not a stack. */
class MetricsSetupError extends Error {}

/**
 * Re-minifying a string with esbuild, for the one metric still measured that way: the resume bootstrap's minified copy,
 * which is printed beside the served inline script and is not budgeted.
 */
async function minified(code, label) {
  const result = await transform(code, { minify: true, loader: "js", target: "es2020" });
  if (typeof result.code !== "string" || result.code.length === 0) {
    throw new Error(`Minifying ${label} produced no output, so the budget would be measured on nothing.`);
  }
  return result.code;
}

/**
 * The default template, built the way a project builds it: the repository's own scaffolder, then the app's own CLI,
 * which is what runs Nitro and writes the deploy tree. Building it here rather than reading a number off the source is
 * the point of the metric: the chunk, its `.br` and its `.gz` are the three files a deploy can serve for it.
 */
async function buildDefaultTemplate() {
  const distBin = path.join(rootDir, "dist", "bin.js");
  const distCreate = path.join(rootDir, "dist", "create.js");
  for (const [file, script] of [
    [distBin, "dist/bin.js"],
    [distCreate, "dist/create.js"],
  ]) {
    if (!existsSync(file)) {
      throw new MetricsSetupError(
        `Runtime metrics need ${script} to build the app they measure. Run "npm run build" first, or pass --artifact <dir> naming an app that already ran \`resux build\`.`,
      );
    }
  }

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-runtime-metrics-"));
  const appRoot = path.join(tempRoot, "runtime-metrics-app");
  const create = spawnSync(
    process.execPath,
    [distCreate, "runtime-metrics-app", "--template", "default", "--yes", "--no-install"],
    { cwd: tempRoot, encoding: "utf8" },
  );
  if (create.status !== 0) {
    throw new MetricsSetupError(`Scaffolding the default template failed: ${firstLine(create.stderr) || firstLine(create.stdout) || `exit ${create.status}`}`);
  }

  // The app installs the framework the way a user does: a packed tarball from this tree, not a symlink to the checkout.
  // The two resolve different dependency versions, and the client chunk bundles Vue - measured 28 Dec 2026 on one tree,
  // a linked app resolved Vue 3.5.47 and a packed install Vue 3.5.48, which put the chunk 2,091 B apart raw and 682 B
  // apart gzipped. The packed install is what a user's app builds, what check:docs-numbers measures and what the README
  // states, so it is the one this metric reports.
  // Windows needs a shell for a .cmd shim: without one Node refuses to spawn it and the status comes back null.
  // The app resolves Vue and Vite from the registry, not from this checkout's lock: the framework declares both as caret
  // ranges, so an app installed today builds with whatever the registry serves. Pin the app's own copies to the locked
  // versions here, before it installs, and check after the install that the pin was honoured - otherwise the guard above
  // passes on the checkout while the number describes a build made by a newer Vue and Vite.
  await pinAppToolchainToLock(rootDir, appRoot);
  const pack = spawnSync(npm, ["pack"], { cwd: rootDir, encoding: "utf8", shell: process.platform === "win32" });
  const packed = (pack.stdout ?? "").trim().split(/\r?\n/).filter(Boolean).pop();
  if (pack.status !== 0 || !packed) {
    throw new MetricsSetupError(`\`npm pack\` failed in the checkout, so the app cannot install the framework it measures: ${firstLine(pack.stderr) || firstLine(pack.stdout) || `exit ${pack.status}`}`);
  }
  const tarball = path.join(rootDir, packed);
  try {
    const install = spawnSync(npm, ["install", tarball, "--no-audit", "--no-fund"], { cwd: appRoot, encoding: "utf8", shell: process.platform === "win32" });
    if (install.status !== 0) {
      throw new MetricsSetupError(`Installing ${packed} into the app failed, so there is no chunk to measure: ${firstLine(install.stderr) || firstLine(install.stdout) || `exit ${install.status}`}`);
    }
    await assertAppToolchainMatchesLock(rootDir, appRoot);
    const build = spawnSync(npm, ["run", "build"], { cwd: appRoot, encoding: "utf8", shell: process.platform === "win32" });
    if (build.status !== 0) {
      throw new MetricsSetupError(`\`resux build\` failed in the default template, so there is no chunk to measure: ${firstLine(build.stderr) || firstLine(build.stdout) || `exit ${build.status}`}`);
    }
    return { appRoot, tempRoot };
  } finally {
    // Unconditional, because a run that throws is exactly the run that leaves the tarball behind: it sits in the
    // checkout root as an untracked file, a clean-tree check reports it, and the next `npm pack` packs the old tarball
    // into the new one. The scratch app under tempRoot is removed by the caller.
    rmSync(tarball, { force: true });
  }
}

/**
 * The app installs nothing: every dependency it needs is the repository's own, linked in by name. That keeps the
 * measurement on the lockfile this repository pins, and it is what makes the build offline.
 *
 * `resuxjs` is linked to the checkout itself and is skipped in the copy loop, because a repository whose node_modules
 * already holds an entry named resuxjs - a stale link, an `npm link`, a workspace self-reference - would otherwise have
 * that entry copied first, the link below would fail with EEXIST, and the app build would stop with "run npm install",
 * which is a wrong diagnosis of a problem that npm install cannot fix.
 */
export async function linkAppModules(checkoutRoot, appModules) {
  await mkdir(appModules, { recursive: true });
  for (const entry of await readdir(path.join(checkoutRoot, "node_modules"))) {
    if (entry === ".bin" || entry === "resuxjs") continue;
    await symlink(path.join(checkoutRoot, "node_modules", entry), path.join(appModules, entry), "dir").catch(() => undefined);
  }
  const packageLink = path.join(appModules, "resuxjs");
  try {
    await symlink(checkoutRoot, packageLink, "dir");
  } catch (error) {
    throw new MetricsSetupError(
      `Could not link this checkout into the app it builds: creating the symlink ${packageLink} -> ${checkoutRoot} failed (${error?.code ?? error?.message ?? String(error)}). Without it the app cannot import resuxjs, and no build can be measured.`,
    );
  }
}

function firstLine(value) {
  return String(value ?? "").split("\n").map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}

/**
 * The chunk a deploy serves for a runtime, read off the deployed public tree: raw bytes, the `.gz` copy and the `.br`
 * copy. All three must be there. A build that stopped writing one of them would otherwise be measured on a neighbour of
 * the file a browser gets, which is how the old source-string ruler went wrong in the first place.
 */
async function readShippedChunk(appRoot, prefix) {
  const directory = path.join(appRoot, SHIPPED_CHUNK_DIR);
  if (!existsSync(directory)) {
    throw new MetricsSetupError(
      `No built app to measure: ${path.join(appRoot, SHIPPED_CHUNK_DIR)} is not there. Run \`resux build\` in that app first, or drop --artifact and let this script build the default template.`,
    );
  }
  const files = (await readdir(directory)).filter((file) => file.startsWith(prefix) && file.endsWith(".mjs"));
  if (files.length !== 1) {
    throw new MetricsSetupError(
      `Expected exactly one ${prefix}*.mjs in ${directory}, found ${files.length}${files.length ? `: ${files.slice(0, 5).join(", ")}` : ""}. The metric would be measuring nothing, or an arbitrary one of them.`,
    );
  }
  const file = path.join(directory, files[0]);
  const sizes = { file: path.relative(appRoot, file).replaceAll(path.sep, "/"), raw: (await stat(file)).size };
  // The gate does not read the .gz: it recompresses the chunk with its own gzipSync, and that number is a few bytes off
  // the file the build wrote. Both are reported so a figure can be quoted against the cap it actually belongs to.
  sizes.gateGzip = gzipSync(await readFile(file)).byteLength;
  for (const [encoding, extension] of [["gzip", ".gz"], ["brotli", ".br"]]) {
    const sibling = `${file}${extension}`;
    if (!existsSync(sibling)) {
      throw new MetricsSetupError(
        `The build wrote ${sizes.file} but not its ${extension} copy. A deploy would serve the raw file to every client, so this measurement would not be the bytes a browser downloads.`,
      );
    }
    sizes[encoding] = (await stat(sibling)).size;
  }
  return sizes;
}

async function fileBytes(filePath) {
  return (await stat(filePath)).size;
}

async function directoryBytes(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  let total = 0;
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await directoryBytes(entryPath);
      total += nested.total;
      files.push(...nested.files);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const bytes = await fileBytes(entryPath);
    total += bytes;
    files.push({
      path: path.relative(rootDir, entryPath).replaceAll(path.sep, "/"),
      bytes
    });
  }

  return {
    total,
    files: files.sort((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
  };
}

function countLines(value) {
  if (value.length === 0) {
    return 0;
  }
  return value.split(/\r?\n/).length;
}

function createLowRedundancyEventName(index, length) {
  let value = "";
  let block = 0;

  while (value.length < length) {
    value += createHash("sha512")
      .update(`resux-resume-budget:${index}:${block}`)
      .digest("base64url");
    block += 1;
  }

  return value.slice(0, length);
}


/**
 * The versions package-lock.json pins for the packages whose identity decides what the client chunk contains.
 */
export function lockedToolchainVersions(root, packages = ["vue", "vite"]) {
  const lockPath = path.join(root, "package-lock.json");
  if (!existsSync(lockPath)) {
    throw new MetricsSetupError(`No package-lock.json in ${root}, so there is nothing to check the installed toolchain against.`);
  }
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  const versions = {};
  for (const name of packages) {
    const locked = lock.packages?.[`node_modules/${name}`]?.version;
    if (!locked) {
      throw new MetricsSetupError(`package-lock.json pins no version for ${name}, so a measurement could not be reproduced from it.`);
    }
    versions[name] = locked;
  }
  return versions;
}

function toolchainDrift(targetRoot, versions, hint) {
  const drifted = [];
  for (const [name, locked] of Object.entries(versions)) {
    const installedPath = path.join(targetRoot, "node_modules", name, "package.json");
    if (!existsSync(installedPath)) {
      throw new MetricsSetupError(`${name} is not installed in ${targetRoot}, so the measurement would not be made with the locked Vue and Vite. ${hint}`);
    }
    const installed = JSON.parse(readFileSync(installedPath, "utf8")).version;
    if (installed !== locked) drifted.push(`${name}: installed ${installed}, package-lock.json pins ${locked}`);
  }
  return drifted;
}

/**
 * Refuses to measure on a tree whose installed Vue or Vite does not match package-lock.json.
 *
 * The client chunk bundles Vue, and the Vite that builds the app decides what the minifier inlines, so a number taken on
 * a drifted tree is a number about a different build. Three CI runs failed on exactly that: a figure recorded here did
 * not match the figure CI measured on the locked tree, and the version check that existed only warned.
 *
 * This covers the checkout. The app the script builds is a second tree with its own resolution, and
 * assertAppToolchainMatchesLock covers that one: a lock in the checkout says nothing about a packed install.
 */
export function assertToolchainMatchesLock(root, packages = ["vue", "vite"]) {
  const versions = lockedToolchainVersions(root, packages);
  const drifted = toolchainDrift(root, versions, "Run npm ci in the checkout first.");
  if (drifted.length > 0) {
    throw new MetricsSetupError(
      `Refusing to record a number on a drifted toolchain - ${drifted.join("; ")}. `
      + "The client chunk bundles Vue and the app's Vite decides what the minifier inlines, so a figure taken here would describe a build CI does not make. Run npm ci in the checkout first.",
    );
  }
  return versions;
}

/**
 * Pins the app's own Vue and Vite to the versions package-lock.json names, before it installs.
 *
 * The framework declares both as caret ranges, so the app it scaffolds resolves them from the registry on the day it
 * installs, not from this checkout's lock: measured 28 Dec 2026, a linked app built with Vue 3.5.47 while a packed
 * install took 3.5.48, and the chunk came out 2,091 B apart raw and 682 B apart gzipped. Writing the locked versions into
 * the app's dependencies is what makes the figure it produces a figure about the locked Vue and Vite.
 */
export async function pinAppToolchainToLock(root, appRoot, packages = ["vue", "vite"]) {
  const versions = lockedToolchainVersions(root, packages);
  const packageJsonPath = path.join(appRoot, "package.json");
  const manifest = JSON.parse(await readFile(packageJsonPath, "utf8"));
  manifest.dependencies = { ...manifest.dependencies, ...versions };
  await writeFile(packageJsonPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return versions;
}

/**
 * Refuses to build the app on a Vue or Vite the lock does not name.
 *
 * The pin above is a request to npm; this is the check that it was honoured. Without it the guard passes on the checkout
 * while the number describes a build made by whatever Vue and Vite the registry served that morning, which is the same
 * failure one layer down.
 */
export async function assertAppToolchainMatchesLock(root, appRoot, packages = ["vue", "vite"]) {
  const versions = lockedToolchainVersions(root, packages);
  const drifted = toolchainDrift(
    appRoot,
    versions,
    "The app is built from a packed tarball and resolves its toolchain from the registry, so the checkout's lock does not pin it; this run pins both versions before install, so an install that ignored the pin is the thing to look at.",
  );
  if (drifted.length > 0) {
    throw new MetricsSetupError(
      `Refusing to record a number on a drifted app toolchain - ${drifted.join("; ")}. `
      + "The app that is measured installs the framework from a packed tarball and resolves Vue and Vite from the registry, so the checkout's lock does not pin them and the number would describe a build CI does not make.",
    );
  }
  return versions;
}

export async function collectRuntimeMetrics(options = {}) {
  if (!options.artifact) assertToolchainMatchesLock(rootDir);
  const sourceRuntimePath = path.join(rootDir, "src/runtime/index.ts");
  const distRuntimePath = path.join(rootDir, "dist/runtime/index.js");
  const distRuntimeDeclarationPath = path.join(rootDir, "dist/runtime/index.d.ts");
  const distResumePath = path.join(rootDir, "dist/runtime/resume.js");
  const distRuntimeDirectory = path.join(rootDir, "dist/runtime");

  let runtimeModule;
  let resumeModule;
  try {
    const revision = Date.now();
    runtimeModule = await import(`${pathToFileURL(distRuntimePath).href}?metrics=${revision}`);
    resumeModule = await import(`${pathToFileURL(distResumePath).href}?metrics=${revision}`);
  } catch (error) {
    throw new Error(
      `Runtime metrics need built output at dist/runtime/index.js. Run \"npm run build\" first. ${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (typeof runtimeModule.getClientRuntimeSource !== "function") {
    throw new Error("dist/runtime/index.js does not export getClientRuntimeSource().");
  }
  if (typeof runtimeModule.getClientRuntimeMediaSource !== "function") {
    throw new Error("dist/runtime/index.js does not export getClientRuntimeMediaSource().");
  }
  if (typeof resumeModule.getStaticResumeBootstrapSource !== "function" || typeof resumeModule.getResumeBootstrapData !== "function") {
    throw new Error("dist/runtime/resume.js does not export getStaticResumeBootstrapSource() and getResumeBootstrapData().");
  }

  const [sourceRuntime, distRuntimeJavaScript, distRuntimeDeclaration, distRuntimeDirectoryStats] = await Promise.all([
    readFile(sourceRuntimePath, "utf8"),
    readFile(distRuntimePath, "utf8"),
    readFile(distRuntimeDeclarationPath, "utf8"),
    directoryBytes(distRuntimeDirectory)
  ]);
  const clientRuntime = runtimeModule.getClientRuntimeSource();
  const mediaRuntime = runtimeModule.getClientRuntimeMediaSource();
  const maxResumeEventNames = resumeModule.RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAMES;
  const maxResumeEventNameLength = resumeModule.RESUX_RESUME_BOOTSTRAP_MAX_EVENT_NAME_LENGTH;
  if (!Number.isInteger(maxResumeEventNames) || maxResumeEventNames <= 0) {
    throw new Error("dist/runtime/resume.js does not expose a valid resume event-count bound.");
  }
  if (!Number.isInteger(maxResumeEventNameLength) || maxResumeEventNameLength <= 0) {
    throw new Error("dist/runtime/resume.js does not expose a valid resume event-name length bound.");
  }
  const worstCaseEventNames = Array.from(
    { length: maxResumeEventNames },
    (_, index) => createLowRedundancyEventName(index, maxResumeEventNameLength),
  );
  if (new Set(worstCaseEventNames).size !== maxResumeEventNames) {
    throw new Error("Resume bootstrap worst-case fixture did not produce distinct event names.");
  }
  // What a page carries for the resume bootstrap: the fixed inline script plus its JSON parameter block.
  const resumeBootData = resumeModule.getResumeBootstrapData({
    eventNames: worstCaseEventNames,
    deferEnhancements: true,
    deferVueIslands: true,
  });
  const resumeBootstrapScript = resumeModule.getStaticResumeBootstrapSource(true);
  const resumeBootstrapData = `<script type="application/json" id="${resumeModule.RESUX_RESUME_BOOT_DATA_ID}">${JSON.stringify(resumeBootData)}</script>`;
  const resumeBootstrap = resumeBootstrapScript + resumeBootstrapData;
  // Both runtime chunks are read off a build, not re-minified here. The media runtime is on the same ruler for the
  // reason its budget sits beside the client runtime's: a change that grows what ships must not be able to pass one of
  // them by being measured on a neighbour of the file.
  const built = options.artifact ? { appRoot: options.artifact, tempRoot: undefined } : await buildDefaultTemplate();
  const resumeBootstrapMinified = (await minified(resumeBootstrapScript, "the resume bootstrap")) + resumeBootstrapData;
  let clientChunk;
  let mediaChunk;
  try {
    clientChunk = await readShippedChunk(built.appRoot, "runtime-client");
    mediaChunk = await readShippedChunk(built.appRoot, "media-");
  } finally {
    // The app is built to be measured, not kept: leaving a temp tree behind after every report adds up in CI.
    if (built.tempRoot) await rm(built.tempRoot, { recursive: true, force: true });
  }

  return {
    sourceRuntimeBytes: Buffer.byteLength(sourceRuntime),
    sourceRuntimeLines: countLines(sourceRuntime),
    distRuntimeJavaScriptBytes: Buffer.byteLength(distRuntimeJavaScript),
    distRuntimeDeclarationBytes: Buffer.byteLength(distRuntimeDeclaration),
    distRuntimeTotalBytes: distRuntimeDirectoryStats.total,
    // What ships: the chunk a deploy serves, its .gz copy and its .br copy, read off the built app. The source
    // measurements are kept beside them for the report, not budgeted.
    generatedClientRuntimeBytes: clientChunk.raw,
    generatedClientRuntimeGzipBytes: clientChunk.gzip,
    generatedClientRuntimeGateGzipBytes: clientChunk.gateGzip,
    generatedClientRuntimeBrotliBytes: clientChunk.brotli,
    generatedClientRuntimeChunk: clientChunk.file,
    generatedClientRuntimeSourceBytes: Buffer.byteLength(clientRuntime),
    generatedClientRuntimeSourceGzipBytes: gzipSync(clientRuntime).byteLength,
    generatedMediaRuntimeBytes: mediaChunk.raw,
    generatedMediaRuntimeGzipBytes: mediaChunk.gzip,
    generatedMediaRuntimeGateGzipBytes: mediaChunk.gateGzip,
    generatedMediaRuntimeBrotliBytes: mediaChunk.brotli,
    generatedMediaRuntimeChunk: mediaChunk.file,
    generatedMediaRuntimeSourceBytes: Buffer.byteLength(mediaRuntime),
    generatedMediaRuntimeSourceGzipBytes: gzipSync(mediaRuntime).byteLength,
    // The resume bootstrap is budgeted on the inline script the page actually serves, not on a minified copy of it: the
    // build inlines the unminified string, and npm run test:perf measures that same string in Chrome against the same
    // cap. Budgeting the minified copy here let a change pass this check while the perf gate failed on the bytes that
    // ship, which is a budget measuring an artifact nobody downloads.
    generatedResumeBootstrapBytes: Buffer.byteLength(resumeBootstrapScript),
    generatedResumeBootstrapGzipBytes: gzipSync(resumeBootstrapScript).byteLength,
    generatedResumeBootstrapMinifiedBytes: Buffer.byteLength(resumeBootstrapMinified),
    generatedResumeBootstrapMinifiedGzipBytes: gzipSync(resumeBootstrapMinified).byteLength,
    generatedResumeBootstrapSourceBytes: Buffer.byteLength(resumeBootstrap),
    generatedResumeBootstrapSourceGzipBytes: gzipSync(resumeBootstrap).byteLength,
    generatedResumeBootstrapEventNames: worstCaseEventNames.length,
    generatedResumeBootstrapEventNameLength: maxResumeEventNameLength,
    distRuntimeFiles: distRuntimeDirectoryStats.files
  };
}

export async function readRuntimeBudgets() {
  const budgets = JSON.parse(await readFile(budgetPath, "utf8"));
  // The client runtime's raw bytes are measured here and capped there: perf-budgets.json owns the ceiling, because the
  // perf gate measures the same file through the network and the two used to hold 190,000 and 196,500 for one number.
  // One ceiling, two readers. The gzip line stays in this file because it is a different ruler - the .gz the build wrote,
  // not the gate's own recompression - and the note beside it says so.
  const perf = JSON.parse(await readFile(perfBudgetPath, "utf8"));
  budgets.generatedClientRuntimeBytes = perf.shippedChunkRawBytes;
  return budgets;
}

const REQUIRED_RUNTIME_BUDGETS = [
  "sourceRuntimeBytes",
  "distRuntimeJavaScriptBytes",
  "distRuntimeDeclarationBytes",
  "generatedClientRuntimeBytes",
  "generatedClientRuntimeGzipBytes",
  "generatedMediaRuntimeBytes",
  "generatedMediaRuntimeGzipBytes",
  "generatedResumeBootstrapBytes",
  "generatedResumeBootstrapGzipBytes",
];

export function checkRuntimeBudgets(metrics, budgets, required = []) {
  const failures = [];
  for (const name of required) {
    if (!Object.hasOwn(budgets, name)) failures.push(`${name}: required budget is missing`);
  }
  for (const [name, limit] of Object.entries(budgets)) {
    // Keys starting with an underscore are notes, not budgets: runtime-size-budget.json records why a limit moved
    // next to the limit itself, so nobody has to rediscover it.
    if (name.startsWith("_")) {
      continue;
    }
    const actual = metrics[name];
    if (typeof actual !== "number") {
      failures.push(`${name}: metric is missing`);
      continue;
    }
    if (!Number.isSafeInteger(actual) || actual <= 0) {
      failures.push(`${name}: metric must be a positive finite integer`);
      continue;
    }
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
      failures.push(`${name}: budget must be a positive finite number`);
      continue;
    }
    if (actual > limit) {
      failures.push(`${name}: ${actual} bytes exceeds ${limit} bytes`);
    }
  }
  return failures;
}

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function renderMarkdown(metrics, budgets) {
  const rows = [
    ["Source runtime", "sourceRuntimeBytes"],
    ["Built runtime JavaScript", "distRuntimeJavaScriptBytes"],
    ["Built runtime declarations", "distRuntimeDeclarationBytes"],
    ["Built runtime directory (includes source maps, reported only)", "distRuntimeTotalBytes"],
    ["Generated browser runtime", "generatedClientRuntimeBytes"],
    ["Generated browser runtime (gzip, the .gz the build wrote)", "generatedClientRuntimeGzipBytes"],
    ["Generated browser runtime (gzip, the gate's recompression)", "generatedClientRuntimeGateGzipBytes"],
    ["Generated browser runtime (brotli, reported)", "generatedClientRuntimeBrotliBytes"],
    ["Generated media runtime (lazy)", "generatedMediaRuntimeBytes"],
    ["Generated media runtime (lazy, gzip, the .gz the build wrote)", "generatedMediaRuntimeGzipBytes"],
    ["Generated media runtime (lazy, gzip, the gate's recompression)", "generatedMediaRuntimeGateGzipBytes"],
    ["Generated media runtime (lazy, brotli, reported)", "generatedMediaRuntimeBrotliBytes"],
    ["Resume-first bootstrap", "generatedResumeBootstrapBytes"],
    ["Resume-first bootstrap (gzip)", "generatedResumeBootstrapGzipBytes"]
  ];
  const output = [
    "## Runtime metrics",
    "",
    `Source lines: **${metrics.sourceRuntimeLines.toLocaleString()}**`,
    "",
    "| Metric | Current | Budget | Status |",
    "| --- | ---: | ---: | --- |"
  ];

  for (const [label, key] of rows) {
    const actual = metrics[key];
    const limit = budgets[key];
    // A metric with no cap is reported, not graded: brotli is what a browser receives, and it has no budget of its own.
    const status = typeof limit === "number" ? (actual <= limit ? "pass" : "over budget") : "reported";
    output.push(`| ${label} | ${formatBytes(actual)} | ${typeof limit === "number" ? formatBytes(limit) : "—"} | ${status} |`);
  }

  output.push("", "Largest built runtime files:", "");
  for (const file of metrics.distRuntimeFiles.slice(0, 10)) {
    output.push(`- \`${file.path}\`: ${formatBytes(file.bytes)}`);
  }
  return output.join("\n");
}

function renderText(metrics, budgets) {
  const failures = checkRuntimeBudgets(metrics, budgets, REQUIRED_RUNTIME_BUDGETS);
  return [
    `source runtime: ${formatBytes(metrics.sourceRuntimeBytes)} (${metrics.sourceRuntimeLines} lines)`,
    `built runtime JS: ${formatBytes(metrics.distRuntimeJavaScriptBytes)}`,
    `built runtime declarations: ${formatBytes(metrics.distRuntimeDeclarationBytes)}`,
    `built runtime directory (includes source maps, reported only): ${formatBytes(metrics.distRuntimeTotalBytes)}`,
    `generated client runtime, the chunk a deploy serves (${metrics.generatedClientRuntimeChunk}): ${formatBytes(metrics.generatedClientRuntimeBytes)} (ceiling from perf-budgets.json)`,
    `generated client runtime gzip, the .gz the build writes beside it: ${formatBytes(metrics.generatedClientRuntimeGzipBytes)}`,
    `generated client runtime brotli, what a browser that accepts br receives: ${formatBytes(metrics.generatedClientRuntimeBrotliBytes)} (reported, not budgeted)`,
    `generated media runtime (lazy, ${metrics.generatedMediaRuntimeChunk}): ${formatBytes(metrics.generatedMediaRuntimeBytes)}`,
    `generated media runtime gzip (lazy): ${formatBytes(metrics.generatedMediaRuntimeGzipBytes)}`,
    `generated media runtime brotli (lazy): ${formatBytes(metrics.generatedMediaRuntimeBrotliBytes)} (reported, not budgeted)`,
    `resume-first bootstrap, the inline script a page serves: ${formatBytes(metrics.generatedResumeBootstrapBytes)} (worst-case ${metrics.generatedResumeBootstrapEventNames} event names × ${metrics.generatedResumeBootstrapEventNameLength} chars)`,
    `resume-first bootstrap gzip, the inline script a page serves: ${formatBytes(metrics.generatedResumeBootstrapGzipBytes)}`,
    `resume-first bootstrap minified (reported, not budgeted): ${formatBytes(metrics.generatedResumeBootstrapMinifiedBytes)}`,
    `resume-first bootstrap minified gzip (reported, not budgeted): ${formatBytes(metrics.generatedResumeBootstrapMinifiedGzipBytes)}`,
    failures.length === 0 ? "runtime budgets: pass" : `runtime budgets: fail\n${failures.join("\n")}`
  ].join("\n");
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const artifactFlag = process.argv.indexOf("--artifact");
  const artifact = artifactFlag >= 0 ? path.resolve(process.argv[artifactFlag + 1] ?? "") : undefined;
  const metrics = await collectRuntimeMetrics({ artifact });
  const budgets = await readRuntimeBudgets();
  const failures = checkRuntimeBudgets(metrics, budgets, REQUIRED_RUNTIME_BUDGETS);

  if (args.has("--json")) {
    process.stdout.write(`${JSON.stringify({ metrics, budgets, failures }, null, 2)}\n`);
  } else if (args.has("--markdown")) {
    process.stdout.write(`${renderMarkdown(metrics, budgets)}\n`);
  } else {
    process.stdout.write(`${renderText(metrics, budgets)}\n`);
  }

  if (args.has("--check") && failures.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    if (error instanceof MetricsSetupError) {
      // Exit 2, distinct from the 1 a budget failure sets: nothing was measured, so nothing here is a verdict on size.
      console.error(`[runtime-metrics] ${error.message}`);
      process.exitCode = 2;
      return;
    }
    console.error(error instanceof Error ? error.stack : error);
    process.exitCode = 1;
  });
}
