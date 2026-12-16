import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = process.cwd();
const fixturesRoot = path.join(repoRoot, "tests", "fixtures");
const relativeRoot = path.relative(repoRoot, fixturesRoot) || fixturesRoot;

// A run with nothing to build verified nothing, and reporting success for it is what lets a quality step keep its place
// while checking nothing at all. Every exit from this script that is not a completed build is a failure.
function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!existsSync(fixturesRoot)) {
  fail(`No ${relativeRoot} directory: this check builds the fixture projects under it, so there is nothing to verify.`);
}

const fixtureProjects = readdirSync(fixturesRoot)
  .map((entry) => path.join(fixturesRoot, entry))
  .filter((candidate) => statSync(candidate).isDirectory())
  .filter((candidate) => existsSync(path.join(candidate, "package.json")))
  .sort();

if (fixtureProjects.length === 0) {
  fail(
    `No fixture project under ${relativeRoot}: this check builds every directory there that has a package.json. `
    + "There is nothing to build, so this run verified nothing and fails rather than report success.",
  );
}

for (const fixture of fixtureProjects) {
  console.log(`Running fixture build: ${path.relative(repoRoot, fixture)}`);
  const result = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], {
    cwd: fixture,
    stdio: "inherit",
    env: process.env
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
