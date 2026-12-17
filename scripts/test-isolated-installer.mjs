import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { resolveNpmCommand } from "./lib/resolve-npm.mjs";
import { packFramework } from "./lib/pack-framework.mjs";

// A strict installer gives the app root only what the app declares. nitropack, h3 and vue then live under the
// framework's own node_modules, and every file the framework writes into the app root has to work anyway: the
// generated nitro.config.ts is loaded by Nitro from the app root, and an island's server chunk is imported at request
// time. Both failed in that shape while an npm install (flat, everything visible) stayed green, so this check installs
// the packed framework with pnpm, builds, starts the built server, and asserts the island's markup is in the response.
// A build-only assertion would have passed while the island was served client-only.
//
// This is the one install job deliberately left on a live `pnpm install`, and the reason is the check's own value: it
// observes pnpm rather than us. What it proves is that a strict installer puts nitropack and vue under the framework's
// own node_modules when the framework is a `file:` dependency. Constructing that nesting ourselves - unpacking the
// tarball and installing its tree with a second, locked install - would make it assert our construction, and it would
// stay green through exactly the pnpm regression it exists to catch. A committed pnpm lock is not an option either:
// pnpm records a local tarball's integrity hash in the lock, so a rebuilt framework fails `--frozen-lockfile` outright
// with "Integrity check failed" until someone rewrites the lock, which is a lockfile diff in every PR that touches src.
//
// The cost is bounded, and it is why this is acceptable rather than an exception we got tired of: this check is not one
// of the four required checks, so an upstream publish window reddens it without blocking a merge. It is the "report
// rather than block" run for the browser job, on every push instead of on a schedule. A red here during an upstream
// window is expected noise, not a defect in the change under test - read the failing package name before assuming
// otherwise. The template, deployment and Production Quality Gates jobs are the ones that install from committed
// lockfiles, and those are the ones that must never reach the registry.

const repoRoot = process.cwd();
const distCreate = path.join(repoRoot, "dist", "create.js");
const npmCommand = resolveNpmCommand();
const npmExecutable = npmCommand.command;
const npmPrefixArgs = npmCommand.args;
const nodeExecutable = process.execPath;
const environment = {
  ...process.env,
  RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-isolated-installer-verification-secret-not-for-production-use",
};

if (!existsSync(distCreate)) {
  console.error("Missing dist/create.js. Run `npm run build` before the isolated installer check.");
  process.exit(1);
}

const pnpmCommand = process.env.RESUX_PNPM_COMMAND ?? "pnpm";

const tarballPath = packFramework({ repoRoot, npmExecutable, npmPrefixArgs });

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-isolated-"));
console.log(`Isolated installer workspace: ${tempRoot}`);

// Two apps, because the nitro.config.ts an app ends up with has two sources and either one can break on its own. The
// scaffolder writes the template's copy, so the first app exercises templates/default/nitro.config.ts. An app that has
// no config at all gets one from createNitroConfig when prepare runs, so the second app exercises the constant the CLI
// writes. One app only would leave that constant pinned by unit tests alone: reverting it kept this check green,
// because the scaffolded app took its config from the template.
const fixtures = [
  { projectName: "starter-isolated", generatesConfig: false },
  { projectName: "starter-isolated-prepared", generatesConfig: true },
];

let failed = false;
try {
  for (const fixture of fixtures) {
    await runFixture(fixture);
  }
  console.log("[isolated] ok");
} catch (error) {
  failed = true;
  console.error(`[isolated] failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await rm(tarballPath, { force: true });
  if (!failed) {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log("\nThe isolated installer check passed.");
}

function runCommand(command, args, options) {
  const needsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env ?? environment,
    stdio: options.stdio ?? "inherit",
    encoding: "utf8",
    shell: needsShell,
  });
}

async function runFixture({ projectName, generatesConfig }) {
  const label = `[isolated] ${projectName}`;
  const projectRoot = path.join(tempRoot, projectName);
  const createResult = runCommand(nodeExecutable, [
    distCreate,
    projectName,
    "--template",
    "default",
    "--yes",
    "--no-install",
  ], { cwd: tempRoot, stdio: "pipe" });
  if (createResult.status !== 0) {
    throw new Error(`scaffold failed for ${projectName}: ${createResult.stderr ?? createResult.stdout ?? ""}`);
  }

  if (generatesConfig) {
    // Removed before the install so the app really has none: prepare has to write it, and the file it writes has to be
    // the one the build then loads from the app root.
    await rm(path.join(projectRoot, "nitro.config.ts"), { force: true });
  }

  await usePackedFramework(projectRoot, tarballPath);
  // No lifecycle scripts: pnpm 10 refuses an install that would ignore a dependency build script, and nothing this
  // check measures needs one. esbuild's binary comes from its platform package.
  runOrFail(`${label} pnpm install`, pnpmCommand, ["install", "--ignore-scripts", "--reporter=append-only"], projectRoot);

  const frameworkEntry = path.join(projectRoot, "node_modules", "resuxjs");
  if (!existsSync(frameworkEntry)) {
    throw new Error(`the framework is not installed at the app root of ${projectName}`);
  }
  for (const hidden of ["nitropack", "vue"]) {
    if (existsSync(path.join(projectRoot, "node_modules", hidden))) {
      throw new Error(`${hidden} is visible at the app root of ${projectName}, so this is not a strict install and the check proves nothing`);
    }
  }

  if (generatesConfig) {
    runOrFail(`${label} resux prepare`, pnpmCommand, ["exec", "resux", "prepare"], projectRoot);
  }

  runOrFail(`${label} resux build`, pnpmCommand, ["exec", "resux", "build"], projectRoot);
  await assertGeneratedConfigImportsTheFramework(projectRoot, projectName);
  await assertIslandMarkupIsServerRendered(projectRoot);
  console.log(`${label} ok`);
}

function runOrFail(label, command, args, cwd) {
  const result = runCommand(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${label} failed with code ${result.status ?? "unknown"}.`);
  }
}

async function usePackedFramework(projectRoot, tarballPath) {
  const packageJsonPath = path.join(projectRoot, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  packageJson.dependencies = packageJson.dependencies ?? {};
  packageJson.dependencies.resuxjs = `file:${tarballPath.replaceAll("\\", "/")}`;
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
}

async function assertGeneratedConfigImportsTheFramework(projectRoot, projectName) {
  const config = await readFile(path.join(projectRoot, "nitro.config.ts"), "utf8");
  const firstLine = config.split("\n")[0]?.trim();
  if (firstLine !== 'import { defineNitroConfig } from "resuxjs/nitro-config";') {
    throw new Error(`${projectName}: nitro.config.ts starts with ${JSON.stringify(firstLine)} instead of the framework's subpath.`);
  }
}

async function assertIslandMarkupIsServerRendered(projectRoot) {
  const port = await getAvailablePort();
  const serverEntry = path.join(projectRoot, ".output", "server", "index.mjs");
  if (!existsSync(serverEntry)) {
    throw new Error("the build wrote no .output/server/index.mjs");
  }
  console.log(`[isolated] serve on port ${port}`);
  const child = spawn(nodeExecutable, [serverEntry], {
    cwd: projectRoot,
    env: { ...environment, PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const logs = [];
  const appendLog = (chunk) => {
    const text = chunk?.toString?.() ?? "";
    if (text) {
      logs.push(text);
      if (logs.length > 100) {
        logs.shift();
      }
    }
  };
  child.stdout.on("data", appendLog);
  child.stderr.on("data", appendLog);

  try {
    const html = await fetchWhenReady(`http://127.0.0.1:${port}/`, 120_000, child, logs);
    if (!/class="vue-island"/.test(html)) {
      throw new Error(
        "the island was not rendered on the server: the response carries no island markup, so a strict install is "
        + `serving it client-only. Server said:\n${logs.join("")}`,
      );
    }
    if (/could not be rendered on the server/.test(logs.join(""))) {
      throw new Error(`the server reported an island it could not render:\n${logs.join("")}`);
    }
  } finally {
    stop(child);
  }
}

async function fetchWhenReady(url, timeoutMs, child, logs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`the server exited with code ${child.exitCode}:\n${logs.join("")}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        return await response.text();
      }
      lastError = new Error(`status ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the server never answered ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}\n${logs.join("")}`);
}

function stop(child) {
  if (child.exitCode !== null || !child.pid) {
    return;
  }
  try {
    if (process.platform === "win32") {
      // An absolute path rather than a bare "taskkill": a shell-free spawn that searches PATH can be answered by a
      // directory earlier in it, which is the finding the PATH rule reports.
      const taskkill = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
      spawnSync(taskkill, ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    } else {
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {
    child.kill("SIGTERM");
  }
}

function getAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
