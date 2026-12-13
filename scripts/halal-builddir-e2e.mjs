#!/usr/bin/env node
// A built app with its own build directory, started the way a host starts it, must enforce the policy it was built with.
//
// Every part of this was fixed separately and each fix was green on its own: the start resolved the report from the
// configured build directory, the policy travelled into the output the server reads, and the source scan stopped reading
// a build directory as project text. What no test held was the whole sequence on one artifact, and the two defects that
// survived were exactly the interaction - a server that booted and answered 451 on everything, and a build that refused
// an artifact carrying its own policy. This runs it end to end, and asserts behaviour rather than exit codes: a body over
// the project's own limit is refused with the project's number in the message, a body under it is served, and a missing
// report still stops the boot.
//
// Usage: node scripts/halal-builddir-e2e.mjs [framework-root]
// The framework root must already be built (dist/ present). It is packed into a tarball, so the app installs the package
// the way a user does rather than resolving this repository.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const frameworkRoot = path.resolve(process.argv[2] ?? process.cwd());
const workRoot = mkdtempSync(path.join(os.tmpdir(), "resux-halal-builddir-e2e-"));
const appRoot = path.join(workRoot, "app");
const elsewhere = path.join(workRoot, "elsewhere");
const PORT = process.env.RESUX_E2E_PORT ?? "4789";
// The ceiling is compared against the canonical serialization the scan builds - the body plus the route, kind and id it
// carries - not against the body alone, so these sizes leave room for that wrapper. The mismatch between the two numbers
// is its own defect and is reported separately rather than papered over here.
const LIMIT = 500;
const OVER_LIMIT = 800;
const UNDER_LIMIT = 100;

function fail(message, detail = "") {
  console.error(`\x1b[31m[halal-builddir-e2e] ${message}\x1b[0m`);
  if (detail) console.error(detail);
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 300_000, ...options });
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** Installs the packed framework into the app: npm when it can reach the registry, an unpacked copy plus links when not. */
function installFramework(tarball) {
  const installed = run("npm", ["install", "--no-audit", "--no-fund", "--install-strategy=hoisted", tarball], {
    cwd: appRoot,
    env: { ...process.env, npm_config_yes: "true" },
  });
  if (installed.status === 0 && existsSync(path.join(appRoot, "node_modules", "resuxjs", "dist", "bin.js"))) {
    return "npm install";
  }
  // Offline: unpack the tarball and link the framework's own dependencies, which is what npm would have resolved. This is
  // the path the local run takes; CI installs from the registry.
  const target = path.join(appRoot, "node_modules", "resuxjs");
  mkdirSync(target, { recursive: true });
  const unpacked = run("tar", ["-xzf", tarball, "-C", target, "--strip-components=1"]);
  if (unpacked.status !== 0) fail("could not unpack the packed framework", unpacked.output);
  const sourceModules = path.join(frameworkRoot, "node_modules");
  for (const name of readdirSync(sourceModules)) {
    if (name === "resuxjs" || name.startsWith(".")) continue;
    const destination = path.join(appRoot, "node_modules", name);
    if (!existsSync(destination)) symlinkSync(path.join(sourceModules, name), destination, "dir");
  }
  if (!existsSync(path.join(target, "dist", "bin.js"))) fail("the unpacked framework has no dist/bin.js");
  return "unpacked tarball with linked dependencies";
}

async function startServer(cwd) {
  const child = spawn(process.execPath, [path.join(appRoot, ".output", "server", "index.mjs")], {
    cwd,
    env: { ...process.env, PORT, NO_COLOR: "1" },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });
  const exited = new Promise((resolve) => child.on("exit", () => resolve()));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/api/under`);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return {
    async status(route) {
      try {
        return (await fetch(`http://127.0.0.1:${PORT}${route}`)).status;
      } catch {
        return 0;
      }
    },
    async body(route) {
      try {
        return await (await fetch(`http://127.0.0.1:${PORT}${route}`)).text();
      } catch {
        return "";
      }
    },
    async stop() {
      child.kill("SIGKILL");
      await exited;
      return { exit: child.exitCode, output };
    },
    get output() {
      return output;
    },
    async waitForExit() {
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 30_000))]);
      return { exit: child.exitCode, output };
    },
  };
}

async function main() {
  try {
    if (!existsSync(path.join(frameworkRoot, "dist", "bin.js"))) fail("the framework root has no dist/bin.js; build it first");
    mkdirSync(appRoot, { recursive: true });
    mkdirSync(elsewhere, { recursive: true });

    writeFileSync(path.join(appRoot, "package.json"), JSON.stringify({ name: "halal-builddir-e2e", version: "0.0.0", type: "module" }, null, 2));
    mkdirSync(path.join(appRoot, "pages"), { recursive: true });
    mkdirSync(path.join(appRoot, "server", "api"), { recursive: true });
    writeFileSync(path.join(appRoot, "pages", "index.vue"), "<template><main>home</main></template>\n");
    writeFileSync(path.join(appRoot, "server", "api", "over.get.ts"), `export default defineEventHandler(() => ({ text: "x".repeat(${OVER_LIMIT}) }));\n`);
    writeFileSync(path.join(appRoot, "server", "api", "under.get.ts"), `export default defineEventHandler(() => ({ text: "x".repeat(${UNDER_LIMIT}) }));\n`);
    writeFileSync(path.join(appRoot, "resux.config.ts"), 'export default defineResuxConfig({ buildDir: ".build-out" });\n');
    writeFileSync(path.join(appRoot, "resux.halal.config.ts"), `export default { halalAI: { runtimeScanMaxCharacters: ${LIMIT} } };\n`);

    const packed = run("npm", ["pack", "--pack-destination", workRoot], { cwd: frameworkRoot });
    if (packed.status !== 0) fail("npm pack failed", packed.output);
    const tarball = path.join(workRoot, readdirSync(workRoot).find((name) => name.endsWith(".tgz")) ?? "");
    if (!existsSync(tarball)) fail("npm pack wrote no tarball", packed.output);
    const how = installFramework(tarball);
    console.log(`[halal-builddir-e2e] framework installed by ${how}`);

    const cliEntry = path.join(appRoot, "node_modules", "resuxjs", "dist", "bin.js");
    // The first run writes the files a project needs, the second is the build this test is about.
    run(process.execPath, [cliEntry, "build"], { cwd: appRoot });
    const built = run(process.execPath, [cliEntry, "build"], { cwd: appRoot });
    if (built.status !== 0) fail("the build with buildDir \".build-out\" failed", built.output);
    if (!existsSync(path.join(appRoot, ".build-out", "halal-report.json"))) fail("the build wrote no report into .build-out");

    for (const cwd of [appRoot, elsewhere]) {
      const server = await startServer(cwd);
      const over = await server.status("/api/over");
      const overBody = await server.body("/api/over");
      const under = await server.status("/api/under");
      const { exit, output } = await server.stop();
      if (over !== 451) fail(`a ${OVER_LIMIT}-character body was not refused when started from ${cwd} (status ${over})`, output);
      if (!overBody.includes(`${LIMIT}-character limit`)) fail(`the refusal does not name the project's own ${LIMIT}-character limit`, overBody);
      if (under !== 200) fail(`a ${UNDER_LIMIT}-character body was not served when started from ${cwd} (status ${under})`, output);
      if (exit !== null && exit !== 0) fail(`the server exited with ${exit} when started from ${cwd}`, output);
      console.log(`[halal-builddir-e2e] started from ${cwd}: over-limit 451 at the project's limit, under-limit 200`);
    }

    rmSync(path.join(appRoot, ".build-out", "halal-report.json"), { force: true });
    const refused = await startServer(elsewhere);
    const { exit, output } = await refused.waitForExit();
    if (exit !== 1) fail(`the server booted without its report (exit ${exit})`, output);
    if (!output.includes("Halal Core report file is missing")) fail("the refusal does not say the report is missing", output);
    console.log("[halal-builddir-e2e] a missing report still stops the boot");
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  }
}

main().catch((error) => fail("unexpected failure", error instanceof Error ? error.stack ?? error.message : String(error)));
