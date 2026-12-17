// Regenerates tests/fixtures/template-lockfiles, the lockfiles the template check installs from.
//
// Why these exist: the template check used to run `npm install` in each scaffold, which resolves every range in that
// scaffold against the live registry on every run. On 2026-12-17 vue-tsc 3.4.3 resolved within five minutes of its own
// publish while the @vue/language-core 3.4.3 it depends on was still missing, and every template job went red for a
// reason that had nothing to do with the change under test. The fixtures freeze one resolution of each dependency set,
// so a run installs the tree that was pinned instead of whatever the registry answers that morning.
//
// The framework itself is deliberately absent from every fixture: it is unpacked from the tarball `npm pack` writes
// (scripts/lib/install-packed-framework.mjs), because a `file:` tarball entry would carry an integrity hash that
// changes on every framework build, and a lockfile that changes on every build is a lockfile nobody can review. The
// framework's declared dependencies are part of the fixture instead, at the ranges it declares, so the tree stays
// reachable and npm keeps it - see installTimePackageJson.
//
// Run this after changing a dependency range in src/create.ts or in the framework's own package.json. The template check
// refuses to run when a fixture no longer matches, and says so.
//
//   npm run build && npm run update:template-lockfiles

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveNpmCommand } from "./lib/resolve-npm.mjs";
import { LOCKFILE_REPRESENTATIVES, installTimePackageJson } from "./lib/template-lockfiles.mjs";

const repoRoot = process.cwd();
const distCreate = path.join(repoRoot, "dist", "create.js");
if (!existsSync(distCreate)) {
  console.error("Missing dist/create.js. Run `npm run build` first.");
  process.exit(1);
}

const frameworkManifest = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const npmCommand = resolveNpmCommand();
const work = await mkdtemp(path.join(os.tmpdir(), "resux-template-lockfiles-"));
const fixtureRoot = path.join(repoRoot, "tests", "fixtures", "template-lockfiles");
const summary = [];

try {
  for (const [set, template] of Object.entries(LOCKFILE_REPRESENTATIVES)) {
    const projectName = `lockfile-${set}`;
    const projectRoot = path.join(work, projectName);
    console.log(`[lockfile:${set}] scaffolding ${template}`);

    run(process.execPath, [distCreate, projectName, "--template", template, "--yes", "--no-install"], work);

    const packageJsonPath = path.join(projectRoot, "package.json");
    const scaffolded = JSON.parse(await readFile(packageJsonPath, "utf8"));
    const installTime = installTimePackageJson({ scaffolded, frameworkManifest });
    await writeFile(packageJsonPath, `${JSON.stringify(installTime, null, 2)}\n`, "utf8");

    run(npmCommand.command, [...npmCommand.args, "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps"], projectRoot);

    const lockfile = JSON.parse(await readFile(path.join(projectRoot, "package-lock.json"), "utf8"));
    if (lockfile.packages["node_modules/resuxjs"]) {
      throw new Error(`the ${set} lockfile carries a framework entry; the framework must stay out of it`);
    }

    const target = path.join(fixtureRoot, set, "package-lock.json");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(lockfile, null, 2)}\n`, "utf8");
    summary.push({
      set,
      template,
      packages: Object.keys(lockfile.packages).length,
      pinned: Object.fromEntries(
        ["vite", "vue", "vue-tsc", "nitropack", "sharp", "typescript", "h3"].map((name) => [name, lockfile.packages[`node_modules/${name}`]?.version ?? "absent"]),
      ),
    });
  }
} finally {
  await rm(work, { recursive: true, force: true });
}

for (const row of summary) {
  console.log(`${row.set} (${row.template}): ${row.packages} packages, ${Object.entries(row.pinned).map(([name, version]) => `${name} ${version}`).join(", ")}`);
}
console.log(`Wrote ${summary.length} lockfiles to ${path.relative(repoRoot, fixtureRoot)}.`);

function run(command, args, cwd) {
  const needsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: needsShell });
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} ${args.slice(0, 2).join(" ")} failed with code ${result.status ?? "unknown"}`);
  }
}
