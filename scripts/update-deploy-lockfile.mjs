// Regenerates tests/fixtures/deploy-lockfile, the lockfile the deploy-target check installs from.
//
// Why it exists: `verify:deploy-targets` used to run `npm install` in its fixture app, which resolves every range in the
// framework's own package.json against the live registry on every run. On 2026-12-17 that exact exposure reddened every
// template job when vue-tsc 3.4.3 resolved minutes after its own publish while the @vue/language-core it depends on was
// still missing. This fixture freezes one resolution of the framework's dependency set, so a run installs the tree that
// was pinned instead of whatever the registry answers that morning.
//
// The framework is absent from the fixture on purpose - it is unpacked from the tarball `npm pack` writes, because a
// `file:` entry would carry an integrity hash that changes on every framework build. Its declared dependencies are part
// of the fixture instead, at the ranges it declares, so the tree stays reachable - see scripts/lib/deploy-lockfile.mjs.
//
// Run this after changing a dependency range in the framework's own package.json. The deploy check refuses to run when
// the fixture no longer matches, and says so.
//
//   npm run update:deploy-lockfile

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveNpmCommand } from "./lib/resolve-npm.mjs";
import { assertDeployLockfileMatches, deployInstallPackageJson, deployLockfilePath } from "./lib/deploy-lockfile.mjs";

const repoRoot = process.cwd();
const frameworkManifest = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const npmCommand = resolveNpmCommand();
const work = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-lockfile-"));

try {
  const installTime = deployInstallPackageJson(frameworkManifest);
  await writeFile(path.join(work, "package.json"), `${JSON.stringify(installTime, null, 2)}\n`, "utf8");

  run(npmCommand.command, [...npmCommand.args, "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], work);

  const lockfile = JSON.parse(await readFile(path.join(work, "package-lock.json"), "utf8"));
  const target = deployLockfilePath(repoRoot);
  assertDeployLockfileMatches(lockfile, installTime, target);

  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");

  const pinned = Object.keys(installTime.dependencies)
    .map((name) => `${name} ${lockfile.packages[`node_modules/${name}`]?.version ?? "absent"}`)
    .join(", ");
  console.log(`${Object.keys(lockfile.packages).length} packages pinned: ${pinned}`);
  console.log(`Wrote ${path.relative(repoRoot, target)}.`);
} finally {
  await rm(work, { recursive: true, force: true });
}

function run(command, args, cwd) {
  const needsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: needsShell });
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} ${args.slice(0, 2).join(" ")} failed with code ${result.status ?? "unknown"}`);
  }
}
