// Measures what a deployed node server actually carries, on the packed framework in a scaffold - the same ruler the
// deploy-prune change (#978) was measured on - and fails when the artifact grows past its budget.
//
// Two builds, because one was not enough: the minimal template has no island, and an app with an island renders it from
// the server artifact (#990), so it carries the Vue server-renderer and everything that path reaches. A budget measured
// only on the island-free build let a 4.0 MB island artifact pass a 3.0 MB cap.
//
// The numbers: the bytes under `.output/server` for both builds (asserted), the absence of the TypeScript compiler and of
// the Vue template compiler chain (asserted - an island is compiled at build time, so `@vue/compiler-*` and
// `@babel/parser` are build-only bytes in a runtime artifact), and the time `import('resuxjs/node')` takes in the
// minimal build (printed, never asserted: a CI runner's clock is not a stable ruler).
//
//   node scripts/test-deploy-artifact.mjs          # report and check
//   node scripts/test-deploy-artifact.mjs --json
//
// Needs a build (`npm run build`); no browser.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const json = process.argv.includes("--json");
const repoRoot = path.resolve(import.meta.dirname, "..");
const budgets = JSON.parse(await readFile(path.join(repoRoot, "deploy-artifact-budget.json"), "utf8"));
const runs = 5;

const fail = (message) => {
  console.error(`[artifact] ${message}`);
  process.exit(1);
};

if (!existsSync(path.join(repoRoot, "dist", "create.js"))) {
  fail("missing dist/create.js. Run `npm run build` first.");
}

// A stale dist measures the checkout, not the release: the first run of this script packed a pre-#978 dist and reported
// 11,950,141 B with the TypeScript compiler present. The packed tarball is built from dist, so dist has to be newer than
// every source file it came from. Cheap to check, and it fails with the fix rather than a number.
const newest = async (dir) => {
  let latest = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) latest = Math.max(latest, await newest(full));
    else if (entry.isFile()) latest = Math.max(latest, (await stat(full)).mtimeMs);
  }
  return latest;
};
const distStamp = (await stat(path.join(repoRoot, "dist", "create.js"))).mtimeMs;
const sourceStamp = Math.max(await newest(path.join(repoRoot, "src")), (await stat(path.join(repoRoot, "package.json"))).mtimeMs);
if (sourceStamp > distStamp) {
  fail("dist is older than src or package.json, so the packed tarball would not be this checkout. Run `npm run build` first.");
}

/**
 * A tool by absolute path, from a fixed set of directories.
 *
 * Sonar's S4036 is the reason this is not `spawnSync("npm", ...)`: a bare name is resolved through PATH, and PATH is
 * whatever the caller's shell made it, which on a developer's machine includes directories anyone can write to. This
 * check runs `npm pack` and `tar` on the framework's own tarball, so it looks for them where they are installed and
 * fails with a sentence when they are not there, rather than running whichever binary the environment happened to put
 * first.
 */
function fixedTool(name) {
  const dirs = [path.dirname(process.execPath)];
  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    dirs.push(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32"), path.join(programFiles, "Git", "usr", "bin"));
  } else {
    dirs.push("/usr/local/bin", "/usr/bin", "/bin");
  }
  const names = process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`] : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (existsSync(full)) {
        return full;
      }
    }
  }
  fail(`${name} was not found in a fixed directory (${dirs.join(", ")}); this check does not search PATH.`);
}

const packed = spawnSync(fixedTool("npm"), ["pack", "--silent"], { cwd: repoRoot, encoding: "utf8" });
if (packed.status !== 0) fail(`npm pack failed:\n${packed.stderr ?? ""}${packed.stdout ?? ""}`);
const tarballName = (packed.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).findLast(Boolean);
const tarball = path.resolve(repoRoot, tarballName);
if (!tarballName || !existsSync(tarball)) fail(`npm pack wrote no tarball (read "${tarballName ?? ""}")`);

const temp = await mkdtemp(path.join(os.tmpdir(), "resux-artifact-"));
const cleanUp = async () => {
  await rm(tarball, { force: true });
  await rm(temp, { recursive: true, force: true });
};

const islandFiles = {
  "islands/vue/Box.vue": `<script setup lang="ts">\nimport { ref } from "vue";\ndefineProps<{ label: string }>();\nconst count = ref(0);\n</script>\n<template>\n  <div><span>{{ label }}</span><button type="button" @click="count++">{{ count }}</button></div>\n</template>\n`,
  "pages/island.vue": `<template>\n  <main><h1>Island</h1><VueIsland name="Box" :props="{ label: 'box' }" /></main>\n</template>\n`,
};

/** A directory's bytes, and the same per top-level package inside its node_modules. */
async function measureTree(dir) {
  let total = 0;
  let maps = 0;
  const packages = new Map();
  const walk = async (current, owner) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        const nextOwner = owner ?? (path.basename(current) === "node_modules" ? entry.name : null);
        await walk(full, nextOwner);
      } else if (entry.isFile()) {
        const size = (await stat(full)).size;
        total += size;
        if (entry.name.endsWith(".map")) maps += size;
        if (owner) packages.set(owner, (packages.get(owner) ?? 0) + size);
      }
    }
  };
  await walk(dir, null);
  return { total, maps, packages };
}

/** Scaffolds, installs the packed framework the way a project does, optionally adds one island, builds, measures. */
async function buildScaffold({ projectName, withIsland }) {
  const appRoot = path.join(temp, projectName);
  const created = spawnSync(process.execPath, [path.join(repoRoot, "dist", "create.js"), projectName, "--template", "minimal", "--yes", "--no-install"], { cwd: temp, encoding: "utf8" });
  if (created.status !== 0) fail(`scaffold ${projectName} failed:\n${created.stderr ?? ""}${created.stdout ?? ""}`);

  const modules = path.join(appRoot, "node_modules");
  const target = path.join(modules, "resuxjs");
  await mkdir(target, { recursive: true });
  const unpacked = spawnSync(fixedTool("tar"), ["-xzf", tarball, "-C", target, "--strip-components=1"], { encoding: "utf8" });
  if (unpacked.status !== 0) fail(`unpacking the tarball into ${projectName} failed:\n${unpacked.stderr ?? ""}`);
  for (const name of await readdir(path.join(repoRoot, "node_modules"))) {
    if (name === "resuxjs" || name.startsWith(".")) continue;
    const destination = path.join(modules, name);
    if (!existsSync(destination)) await symlink(path.join(repoRoot, "node_modules", name), destination, "dir");
  }
  if (withIsland) {
    for (const [relativePath, source] of Object.entries(islandFiles)) {
      const file = path.join(appRoot, relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, source, "utf8");
    }
  }

  const cliEntry = path.join(target, "dist", "bin.js");
  if (!existsSync(cliEntry)) fail("the unpacked framework has no dist/bin.js");
  const built = spawnSync(process.execPath, [cliEntry, "build"], {
    cwd: appRoot,
    encoding: "utf8",
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-artifact-measurement-secret-0123456789" },
  });
  if (built.status !== 0) fail(`the ${projectName} build failed:\n${built.stderr ?? ""}${built.stdout ?? ""}`);

  const serverDir = path.join(appRoot, ".output", "server");
  const tree = await measureTree(serverDir);
  const present = (name) => existsSync(path.join(serverDir, "node_modules", name));
  return {
    appRoot,
    target,
    serverBytes: tree.total,
    mapBytes: tree.maps,
    packages: tree.packages,
    typescriptPresent: present("typescript"),
    compilerPresent: present("@vue/compiler-core") || present("@vue/compiler-dom") || present("@vue/compiler-ssr") || present("@babel/parser"),
  };
}

try {
  const minimal = await buildScaffold({ projectName: "artifact-app", withIsland: false });
  const island = await buildScaffold({ projectName: "artifact-island", withIsland: true });

  // Five cold processes, each importing the framework once: the median is the number, the spread is printed with it.
  const importMs = [];
  for (let index = 0; index < runs; index++) {
    const sample = spawnSync(process.execPath, ["-e", 'const start = performance.now(); await import("resuxjs/node"); process.stdout.write(String(performance.now() - start));'], { cwd: minimal.appRoot, encoding: "utf8" });
    const value = Number.parseFloat(sample.stdout ?? "");
    if (sample.status !== 0 || !Number.isFinite(value)) fail(`import('resuxjs/node') failed:\n${sample.stderr ?? ""}`);
    importMs.push(value);
  }
  const sorted = [...importMs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];

  const failures = [];
  for (const [label, build] of [["minimal", minimal], ["with one island", island]]) {
    if (build.serverBytes >= budgets.nodeServerBytes) {
      failures.push(`${label}: node .output/server measured ${build.serverBytes} B, budget ${budgets.nodeServerBytes} B`);
    }
    if (build.typescriptPresent) failures.push(`${label}: the TypeScript compiler is inside the artifact again`);
    if (build.compilerPresent) {
      failures.push(`${label}: the Vue template compiler chain is inside the artifact (an island is compiled at build time)`);
    }
  }

  // The packages the island adds, largest first, so a delta is attributable rather than a single number.
  const added = [...island.packages.entries()]
    .map(([name, bytes]) => [name, bytes - (minimal.packages.get(name) ?? 0)])
    .filter(([, delta]) => delta > 0)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 8);

  const result = {
    node: process.version,
    runs,
    minimalServerBytes: minimal.serverBytes,
    islandServerBytes: island.serverBytes,
    minimalMapBytes: minimal.mapBytes,
    islandMapBytes: island.mapBytes,
    islandDeltaBytes: island.serverBytes - minimal.serverBytes,
    serverBudgetBytes: budgets.nodeServerBytes,
    typescriptPresent: minimal.typescriptPresent || island.typescriptPresent,
    compilerPresent: minimal.compilerPresent || island.compilerPresent,
    islandAddedPackages: added.map(([name, delta]) => ({ name, bytes: delta })),
    importMs: importMs.map((value) => Number(value.toFixed(1))),
    importMedianMs: Number(median.toFixed(1)),
    importMinMs: Number(sorted[0].toFixed(1)),
    importMaxMs: Number(sorted.at(-1).toFixed(1)),
    failures,
  };
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\nresux deploy artifact: packed tarball, minimal scaffold, Node ${process.version}\n`);
    console.log(`minimal, no island       ${minimal.serverBytes} B`);
    console.log(`minimal, one island      ${island.serverBytes} B  (+${result.islandDeltaBytes} B)`);
    console.log(`budget                   ${budgets.nodeServerBytes} B for either build`);
    console.log(`source maps in artifact  ${minimal.mapBytes} B minimal, ${island.mapBytes} B with an island (counted inside the totals above)`);
    console.log(`typescript in artifact   ${result.typescriptPresent ? "yes" : "no"}`);
    console.log(`vue compiler in artifact ${result.compilerPresent ? "yes" : "no"}`);
    if (added.length > 0) {
      console.log(`largest packages the island adds:`);
      for (const [name, delta] of added) console.log(`  ${name.padEnd(22)} +${delta} B`);
    }
    console.log(`import('resuxjs/node')   median ${median.toFixed(1)} ms over ${runs} cold processes (min ${sorted[0].toFixed(1)}, max ${sorted.at(-1).toFixed(1)}) - printed, not asserted`);
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  }
} finally {
  await cleanUp();
}
