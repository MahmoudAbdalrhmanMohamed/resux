// Measures what a deployed node server actually carries, on the packed framework in a scaffold - the same ruler the
// deploy-prune change (#978) was measured on - and fails when the artifact grows past its budget.
//
// The two numbers: the bytes under `.output/server` (asserted) and the time `import('resuxjs/node')` takes inside the
// artifact (printed, never asserted: a CI runner's clock is not a stable ruler, and a timing gate that flakes is
// disabled within a month). The structural half is asserted too: the TypeScript compiler must not be in the artifact.
//
//   node scripts/test-deploy-artifact.mjs          # report and check
//   node scripts/test-deploy-artifact.mjs --json
//
// Needs a build (`npm run build`); no browser.
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink } from "node:fs/promises";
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
const appRoot = path.join(temp, "artifact-app");
const cleanUp = async () => {
  await rm(tarball, { force: true });
  await rm(temp, { recursive: true, force: true });
};

try {
  // Scaffold exactly as a project does, then install the packed framework the way the browser harness does: unpack the
  // tarball, and symlink every other dependency from the repo's lockfile-pinned node_modules.
  const created = spawnSync(process.execPath, [path.join(repoRoot, "dist", "create.js"), "artifact-app", "--template", "minimal", "--yes", "--no-install"], { cwd: temp, encoding: "utf8" });
  if (created.status !== 0) fail(`scaffold failed:\n${created.stderr ?? ""}${created.stdout ?? ""}`);

  const modules = path.join(appRoot, "node_modules");
  const target = path.join(modules, "resuxjs");
  await mkdir(target, { recursive: true });
  const unpacked = spawnSync(fixedTool("tar"), ["-xzf", tarball, "-C", target, "--strip-components=1"], { encoding: "utf8" });
  if (unpacked.status !== 0) fail(`unpacking the tarball failed:\n${unpacked.stderr ?? ""}`);
  for (const name of await readdir(path.join(repoRoot, "node_modules"))) {
    if (name === "resuxjs" || name.startsWith(".")) continue;
    const destination = path.join(modules, name);
    if (!existsSync(destination)) await symlink(path.join(repoRoot, "node_modules", name), destination, "dir");
  }

  const cliEntry = path.join(target, "dist", "bin.js");
  if (!existsSync(cliEntry)) fail("the unpacked framework has no dist/bin.js");
  const built = spawnSync(process.execPath, [cliEntry, "build"], {
    cwd: appRoot,
    encoding: "utf8",
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-artifact-measurement-secret-0123456789" },
  });
  if (built.status !== 0) fail(`the scaffold build failed:\n${built.stderr ?? ""}${built.stdout ?? ""}`);

  const serverDir = path.join(appRoot, ".output", "server");
  const bytes = async (dir) => {
    let total = 0;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += await bytes(full);
      else if (entry.isFile()) total += (await stat(full)).size;
    }
    return total;
  };
  const serverBytes = await bytes(serverDir);

  // The compiler was 23 MB of the artifact before the prune; its presence is a structural fact, not a measurement.
  const compilerPresent = existsSync(path.join(serverDir, "node_modules", "typescript"))
    || existsSync(path.join(target, "node_modules", "typescript"));

  // Five cold processes, each importing the framework once: the median is the number, the spread is printed with it.
  const importMs = [];
  for (let index = 0; index < runs; index++) {
    const sample = spawnSync(process.execPath, ["-e", 'const start = performance.now(); await import("resuxjs/node"); process.stdout.write(String(performance.now() - start));'], { cwd: appRoot, encoding: "utf8" });
    const value = Number.parseFloat(sample.stdout ?? "");
    if (sample.status !== 0 || !Number.isFinite(value)) fail(`import('resuxjs/node') failed:\n${sample.stderr ?? ""}`);
    importMs.push(value);
  }
  const sorted = [...importMs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];

  const failures = [];
  if (serverBytes >= budgets.nodeServerBytes) {
    failures.push(`node .output/server: measured ${serverBytes} B, budget ${budgets.nodeServerBytes} B`);
  }
  if (compilerPresent) failures.push("the TypeScript compiler is inside the artifact again");

  const result = {
    node: process.version,
    runs,
    serverBytes,
    serverBudgetBytes: budgets.nodeServerBytes,
    compilerPresent,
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
    console.log(`node .output/server      ${serverBytes} B (budget ${budgets.nodeServerBytes} B)`);
    console.log(`typescript in artifact   ${compilerPresent ? "yes" : "no"}`);
    console.log(`import('resuxjs/node')   median ${median.toFixed(1)} ms over ${runs} cold processes (min ${sorted[0].toFixed(1)}, max ${sorted.at(-1).toFixed(1)}) - printed, not asserted`);
  }
  if (failures.length > 0) {
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  }
} finally {
  await cleanUp();
}
