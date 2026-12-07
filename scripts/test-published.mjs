// Runs the test suite against an installed resuxjs instead of the repo checkout, so packaging gaps surface: a test
// that passes here is reading only what a project installing the package actually gets.
//
//   npm run test:published                      # against ./node_modules/resuxjs
//   npm run test:published -- --package /path/to/app/node_modules/resuxjs
//
// Test files that import repo internals (../src, ../scripts, ../packages) cannot run against a package and are
// skipped, with the count printed.
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const packageFlag = args.indexOf("--package");
const packageDir = path.resolve(
  packageFlag >= 0 ? args[packageFlag + 1] : process.env.RESUX_PACKAGE || path.join(repoRoot, "node_modules", "resuxjs"),
);
const keep = args.includes("--keep");

const manifest = JSON.parse(await readFile(path.join(packageDir, "package.json"), "utf8").catch(() => "{}"));
if (manifest.name !== "resuxjs") {
  console.error(`[test:published] ${packageDir} is not an installed resuxjs (found ${manifest.name ?? "nothing"}).`);
  process.exit(1);
}
console.log(`[test:published] resuxjs ${manifest.version} from ${packageDir}`);

// The tests run inside the project that installed the package, so `resuxjs` resolves the way it does for that
// project - no symlinked node_modules, which Vite's resolver does not follow.
const appRoot = path.dirname(path.dirname(packageDir));
const resultsFile = path.join(os.tmpdir(), `resux-published-results-${process.pid}.json`);
const temp = await mkdtemp(path.join(appRoot, "resux-published-"));
try {
  await cp(path.join(repoRoot, "tests"), path.join(temp, "tests"), { recursive: true });
  // Deliberately no package.json in temp: the repo's own manifest is named "resuxjs", so copying it there makes the
  // temp folder look like the framework package and every bare "resuxjs/..." import resolves to a copy with no dist.
  // Without it, resolution walks up to the app that installed the package, which is the point of this configuration.
  // The config lives in temp and the child runs from temp, so its patterns are plain relative paths. Keeping them
  // relative to the app instead meant a test that creates scratch files under process.cwd()/tests failed here and
  // passed in the checkout, which is the kind of published-only difference this configuration must not invent.
  const configPath = path.join(temp, "vitest.config.mjs");
  const rel = (value) => path.relative(appRoot, value).split(path.sep).join("/");
  await writeFile(configPath, `import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    testTimeout: 60000
  }
});
`);

  // These import the icon modules from src/. The same modules ship in dist/, so point the copied test at the built
  // file instead of skipping it: the package surface does not export them, and a bare resuxjs/dist/... specifier is
  // blocked by the exports map, but an absolute path to the built file loads.
  const builtFileTests = new Set([
    "icons/parser.test.ts",
    "icons/cache.test.ts",
    "icons/api-fetcher.test.ts",
    "icons-regressions.test.ts",
  ]);
  for (const file of builtFileTests) {
    const target = path.join(temp, "tests", file);
    const source = await readFile(target, "utf8");
    await writeFile(
      target,
      source.replace(/(from\s+")[./]*(?:\.\.\/)+src\//g, `$1${path.join(packageDir, "dist")}/`),
    );
  }

  // A test that imports repo source tests the checkout, not the package.
  // Imports, but also plain path strings: some tests read ../scripts or ../templates by URL.
  const repoInternal = /\.\.\/(?:src|scripts|packages|templates|dist)\//;
  // These read the checkout itself - its manifest, its lockfile, its src/ tree - rather than the package's behaviour, so
  // they cannot pass against an installed copy: there is no src/ next to it and its version is the published one.
  const repoOnly = new Set([
    "package.test.ts",
    "node-engine-dependencies.test.ts",
    "cli-runtime-boundary.test.ts",
    "server-globals-match-runtime.test.ts",
    "packages-config-type.test.ts",
  ]);
  const skipped = [];
  for (const file of await readdir(path.join(temp, "tests"), { recursive: true })) {
    if (!file.endsWith(".test.ts")) continue;
    if (repoOnly.has(path.basename(file))) {
      skipped.push(rel(path.join(temp, "tests", file)));
      continue;
    }
    const source = await readFile(path.join(temp, "tests", file), "utf8");
    if (repoInternal.test(source)) skipped.push(`${rel(path.join(temp, "tests", file))}`);
  }
  console.log(`[test:published] skipping ${skipped.length} test files that import repo internals`);

  // Everything that is not this script's own flag goes to vitest (--shard, --reporter, filters).
  const passthrough = args.filter((arg, index) => arg !== "--keep" && arg !== "--package" && index !== packageFlag + 1);
  const cli = [path.join(appRoot, "node_modules", "vitest", "vitest.mjs"), "run", "--config", configPath, ...passthrough];
  // A machine-readable copy of the results, so the expected-failure gate below can compare test by test. The default
  // reporter still prints unless the caller asked for one.
  if (!passthrough.some((arg) => arg === "--reporter" || arg.startsWith("--reporter="))) cli.push("--reporter=default");
  cli.push("--reporter=json", `--outputFile.json=${resultsFile}`);
  // The child runs from temp, so --exclude has to be relative to temp, not to the app.
  for (const file of skipped) cli.push("--exclude", path.relative(temp, path.join(appRoot, file)));
  // Fixtures that build in the OS temp dir have no node_modules of their own, so the server bundle they produce cannot
  // resolve "resuxjs" and every request fails with "Cannot find package 'resuxjs'". One link at the temp root covers
  // every such fixture without each test file having to know where the package lives; Node walks up from the fixture
  // root and finds it there. It is removed again below, so a later run against a different package does not reuse it.
  const tempLink = path.join(os.tmpdir(), "node_modules", "resuxjs");
  await mkdir(path.dirname(tempLink), { recursive: true });
  await rm(tempLink, { recursive: true, force: true });
  await symlink(packageDir, tempLink, "junction");
  // A run that is killed - Ctrl-C, a CI timeout - never reaches the finally block below, and a leftover link at the temp
  // root changes what the *next* suite run resolves: a checkout run of deploy.test.ts then finds this package and fails
  // on a missing dependency. Clean up on the signals that a kill actually sends.
  const cleanup = async () => {
    await rm(tempLink, { recursive: true, force: true });
    await rm(configPath, { force: true });
    if (!keep) await rm(temp, { recursive: true, force: true });
  };
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
    process.once(signal, () => {
      void cleanup().finally(() => process.exit(code));
    });
  }
  const child = spawn(process.execPath, cli, {
    // The copied tests live in temp/tests, and a few of them create scratch directories relative to process.cwd() (for
    // example v-for-numeric-range writes to cwd/tests/.range-*). Run from temp so "tests" is where the checkout has it;
    // temp sits inside the app, so "resuxjs" still resolves to the installed package by walking up.
    cwd: temp,
    stdio: "inherit",
    env: {
      ...process.env,
      RESUX_PACKAGE: packageDir,
      // Deliberately unset, and do not "fix" this by setting it here or in tests/setup.ts: the Halal guard only demands
      // a signed report when a signing secret is present, so with a secret every fixture server in the suite rejects its
      // own start, and the repo's halal tests assert the no-secret path and fail. Unset, the guard warns and continues,
      // which is what the tests exercise.
      RESUX_HALAL_REPORT_SIGNING_SECRET: undefined,
    },
  });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  process.exitCode = code ?? 1;

  // The published baseline moves: every fix that lands makes the installed version fail one more test. Recording the
  // expected failures here, and failing both ways, keeps a count in a PR description from rotting into a false
  // regression, and keeps a published-only failure from being waved through as "probably a version gap".
  const expectedFile = path.join(repoRoot, "scripts/published-expected-failures.json");
  const expected = JSON.parse(await readFile(expectedFile, "utf8").catch(() => '{"entries":[]}'));
  if (expected.forVersion && expected.forVersion !== manifest.version) {
    console.log(
      `[test:published] the expected-failure list was written for ${expected.forVersion}, this run used ${manifest.version}: update it`,
    );
  }
  const results = JSON.parse(await readFile(resultsFile, "utf8").catch(() => "{}"));
  const nameOf = (file, assertion) => `${path.basename(file.name)} :: ${assertion.fullName || assertion.title}`;
  const failed = new Map();
  const ran = new Set();
  for (const file of results.testResults ?? []) {
    for (const assertion of file.assertionResults ?? []) {
      const name = nameOf(file, assertion);
      ran.add(name);
      if (assertion.status === "failed") failed.set(name, assertion);
    }
  }
  const listed = new Map((expected.entries ?? []).map((entry) => [entry.test, entry.reason]));
  const unlisted = [...failed.keys()].filter((name) => !listed.has(name));
  const passing = [...listed.keys()].filter((name) => ran.has(name) && !failed.has(name));
  console.log(
    `[test:published] ${results.numTotalTests ?? 0} tests, ${results.numFailedTests ?? 0} failed, ${listed.size} listed as expected to fail for ${expected.forVersion ?? "unknown"}`,
  );
  if (unlisted.length > 0) {
    console.error(`[test:published] ${unlisted.length} failure(s) that are not in scripts/published-expected-failures.json:`);
    for (const name of unlisted) console.error(`  - ${name}`);
    console.error("[test:published] a published-only failure is the reason this configuration exists: fix it, or add it with a reason");
  }
  if (passing.length > 0) {
    console.error(`[test:published] ${passing.length} test(s) listed as expected to fail but passing: remove them from the file`);
    for (const name of passing) console.error(`  - ${name} (${listed.get(name)})`);
  }
  // With the results in hand the listed set decides the exit code: failures that are all expected are a pass for this
  // configuration, and anything else is not. Without results (the child crashed before writing them) keep its code.
  if (results.testResults) process.exitCode = unlisted.length > 0 || passing.length > 0 ? 1 : 0;
  if (keep) console.log(`[test:published] kept ${temp}`);
} finally {
  await rm(path.join(os.tmpdir(), "node_modules", "resuxjs"), { recursive: true, force: true });
  await rm(resultsFile, { force: true });
  if (!keep) await rm(temp, { recursive: true, force: true });
  await rm(path.join(temp, "vitest.config.mjs"), { force: true });
}
