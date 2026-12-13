// Shared by scripts/test-browser.mjs and scripts/benchmark.mjs: scaffold an app from the packed framework,
// build it, start the production server and launch Chromium.
// Needs `playwright-core` (installed with --no-save in CI) and a Chrome or Chromium binary
// (CHROME_BIN, or google-chrome-stable / chromium on PATH).
import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

const repoRoot = process.cwd();
const distCreate = path.join(repoRoot, "dist", "create.js");
const npmExecutable = "npm";
/**
 * The exit code a browser script leaves when the app it needs could not be built, started or launched. Distinct on
 * purpose: an install that dies on an upstream registry outage and a check that fails are different events, and a
 * caller that cannot tell them apart reads the first as the second. scripts/test-browser-mutations.mjs treats this
 * code as "no verdict" rather than as "the check did not go red".
 */
export const HARNESS_SETUP_EXIT_CODE = 78;

/** A failure before any check ran: the app could not be scaffolded, installed, built or started. */
class HarnessSetupError extends Error {
  constructor(stage, detail) {
    super(`${stage} failed, so no check ran`);
    this.stage = stage;
    this.detail = detail;
  }
}
const env = {
  ...process.env,
  RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-browser-test-secret-not-for-production-use",
};

/**
 * Builds the app from `files` and returns { port, browser, close(keepFiles) }. Exits the process on setup problems.
 *
 * `options.assets` copies files the fixture cannot hold as text, such as a video the player has to decode: a map of a
 * path inside the project to a file on disk. Text fixtures go in `files`, which is what almost everything uses.
 */
export async function startBrowserApp(files, readyRoute, options = {}) {
  if (!existsSync(distCreate)) {
    console.error("Missing dist/create.js. Run `npm run build` before browser tests.");
    process.exit(1);
  }
  const { chromium } = await import(process.env.RESUX_PLAYWRIGHT_CORE ?? "playwright-core");
  const chromePath = findChrome();
  if (!chromePath) {
    // Nothing has been built yet, so there is nothing to clean up: report it in the same shape as the steps below.
    console.error(`[browser] setup failed at browser: no check ran, so nothing here is a verdict on the code.`);
    console.error("No Chrome or Chromium found. Set CHROME_BIN to the browser binary these checks should use.");
    process.exit(HARNESS_SETUP_EXIT_CODE);
  }
  const pack = run(npmExecutable, ["pack"], { cwd: repoRoot, stdio: "pipe" });
  if (pack.status !== 0) {
    process.stderr.write(`${pack.stderr ?? ""}${pack.stdout ?? ""}`);
    process.exit(pack.status ?? 1);
  }
  const tarballName = (pack.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).findLast(Boolean);
  const tarballPath = path.resolve(repoRoot, tarballName);
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-browser-"));
  // A check that renders the starter itself passes its template and project name, so the app it measures is the one
  // the scaffolder gives a stranger rather than a fixture written to look like it.
  const template = options.template ?? "minimal";
  const projectName = options.projectName ?? "browser-app";
  const projectRoot = path.join(tempRoot, projectName);
  let server;
  let browser;
  const close = async (keepFiles) => {
    await browser?.close();
    server?.kill("SIGTERM");
    await rm(tarballPath, { force: true });
    if (!keepFiles) await rm(tempRoot, { recursive: true, force: true });
  };
  try {
    const create = run(process.execPath, [distCreate, projectName, "--template", template, "--yes", "--no-install"], {
      cwd: tempRoot,
      stdio: "pipe",
    });
    if (create.status !== 0) {
      throw new HarnessSetupError("scaffold", `${create.stdout ?? ""}${create.stderr ?? ""}`);
    }
    const packageJsonPath = path.join(projectRoot, "package.json");
    const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
    packageJson.dependencies = { ...packageJson.dependencies, resuxjs: `file:${tarballPath.replaceAll("\\", "/")}` };
    await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
    for (const [relativePath, source] of Object.entries(files)) {
      const target = path.join(projectRoot, relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, source, "utf8");
    }
    for (const [relativePath, sourcePath] of Object.entries(options.assets ?? {})) {
      const target = path.join(projectRoot, relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(sourcePath, target);
    }
    console.log(`[browser] fixtures: ${Object.keys(files).join(", ")}`);
    runOrFail("npm install", npmExecutable, ["install", "--no-audit", "--no-fund", "--package-lock=false", "--legacy-peer-deps"], projectRoot);
    runOrFail("npm run build", npmExecutable, ["run", "build"], projectRoot);

    const port = await getAvailablePort();
    server = spawn(process.execPath, [path.join(projectRoot, ".output", "server", "index.mjs")], {
      cwd: projectRoot,
      env: { ...env, PORT: String(port), HOST: "127.0.0.1", NITRO_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const logs = [];
    server.stdout.on("data", (chunk) => logs.push(String(chunk)));
    server.stderr.on("data", (chunk) => logs.push(String(chunk)));
    if (!(await waitForHttp(`http://127.0.0.1:${port}/${readyRoute}`, 60_000))) {
      throw new HarnessSetupError("start", logs.join(""));
    }
    try {
      browser = await chromium.launch({ executablePath: chromePath, args: ["--no-sandbox"] });
    } catch (error) {
      throw new HarnessSetupError("browser launch", error instanceof Error ? error.message : String(error));
    }
    return { port, browser, close };
  } catch (error) {
    await close(true);
    if (error instanceof HarnessSetupError) {
      console.error(`[browser] setup failed at ${error.stage}: no check ran, so nothing here is a verdict on the code.`);
      if (error.detail.trim()) console.error(error.detail.trimEnd());
      process.exit(HARNESS_SETUP_EXIT_CODE);
    }
    throw error;
  }
}

function findChrome() {
  const candidates = [process.env.CHROME_BIN, "google-chrome-stable", "google-chrome", "chromium", "chromium-browser"].filter(Boolean);
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (existsSync(candidate)) return candidate;
      continue;
    }
    // Playwright needs a path, not a name it resolves itself: handing it "google-chrome-stable" fails with
    // "executable doesn't exist at google-chrome-stable" on a machine where the binary is on PATH and CHROME_BIN is
    // not set. So probe the name for a runnable binary, then return the path that probe proved.
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status !== 0) continue;
    const resolved = resolveOnPath(candidate);
    if (resolved) return resolved;
  }
  return undefined;
}

/** The path a bare command name resolves to on this machine's PATH, or undefined when it does not resolve. */
function resolveOnPath(name) {
  const locator = process.platform === "win32" ? "where" : "which";
  const found = spawnSync(locator, [name], { encoding: "utf8" });
  if (found.status !== 0) return undefined;
  const first = (found.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first && existsSync(first) ? first : undefined;
}

function run(command, args, options) {
  const needsShell = process.platform === "win32" && !command.toLowerCase().endsWith(".exe");
  return spawnSync(command, args, {
    cwd: options.cwd,
    env,
    stdio: options.stdio ?? "inherit",
    encoding: "utf8",
    shell: needsShell,
  });
}

function runOrFail(label, command, args, cwd) {
  // Captured rather than inherited: the reason a nested install died is in the child's stderr, and a caller that only
  // gets an exit code reports a mutation that never ran as a mutation that did not go red.
  const result = run(command, args, { cwd, stdio: "pipe" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    throw new HarnessSetupError(label, output);
  }
  if (output.trim()) process.stdout.write(output);
}

async function getAvailablePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve) => probe.close(resolve));
  if (!port) throw new Error("Unable to allocate a local port.");
  return port;
}

async function waitForHttp(url, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.status >= 200 && response.status < 500) return true;
    } catch {
      // keep polling
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}
