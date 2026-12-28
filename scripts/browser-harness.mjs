// Shared by scripts/test-browser.mjs and scripts/benchmark.mjs: scaffold an app from the packed framework,
// build it, start the production server and launch Chromium.
// Needs `playwright-core` (installed with --no-save in CI) and a Chrome or Chromium binary
// (CHROME_BIN, or google-chrome-stable / chromium on PATH).
import { spawn, spawnSync } from "node:child_process";
import { applySiteUrlToProject } from "./lib/site-url-config.mjs";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";

// A note for whoever writes the next browser check, because two of the nine scripts here had the same hole:
//
// - A server-shape assertion comes from a no-JS capture: fetch the route without running any client script, and assert
//   on that response. scripts/test-browser-checkbox-radio-model.mjs opens a static page for exactly this and is the
//   pattern to copy.
// - A no-JS capture only proves a shape if the response contains the element you are asserting about. Assert the
//   element is there first, then assert its shape; a claim that a missing element has no closing tag is true of every
//   page in the world and proves nothing.
// - A hydrated-DOM assertion is a different property and belongs in its own check under its own name. Reading
//   document markup after the client has run and comparing it to a server-rendered string measures whichever of the two
//   finished first.
// - A check whose subject is a shape (a void element carries no closing tag, an attribute is absent) asserts the shape,
//   never whole markup. A snapshot equality breaks on the next harmless attribute the client adds and then reports a
//   failure about something it was not named for.
//
// The cost of getting this wrong is not a flaky test: it is a red main on a commit that changed nothing, and a check
// that has been passing on timing rather than on the property it claims.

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

/**
 * The page the resume preflight drives: one button, one number, nothing else. It is written into every app this harness
 * builds, because the preflight has to run on every invocation and a check that a script has to remember to call is a
 * check that one script will not.
 *
 * A page, not a marker: `window.__RESUX__` exists as soon as the inline bootstrap parses the payload, so a page whose
 * hydration never happens still has it. The only honest signal that the client runtime attached is that something a
 * visitor can do changes what they see.
 */
const RESUME_PROBE_ROUTE = "harness-resume-probe";
const RESUME_PROBE_FILE = `pages/${RESUME_PROBE_ROUTE}.vue`;
const RESUME_PROBE_SELECTOR = "#resume-probe";
const RESUME_PROBE_SOURCE = `<script setup lang="ts">
const count = ref(0)
function bump() { count.value++ }
</script>
<template><main><button id="resume-probe" @click="bump">{{ count }}</button></main></template>
`;

/**
 * Proves the client runtime attaches in this environment before any check runs, and proves it the way a visitor would:
 * click a button and watch the number change.
 *
 * This exists because a run on a machine where the runtime never attaches produced ten red interaction cases that read
 * as a broken framework. The distinction it makes is the whole point:
 *
 * - An environment that cannot run page scripts, or cannot fetch the runtime at all, is a setup failure (78): no check
 *   ran, so nothing in the job is a verdict on the code.
 * - A runtime that is reachable and still does nothing is the code, and stays red. A preflight that swallowed that would
 *   be worse than no preflight: it would turn a real hydration defect into a silent skip.
 *
 * Cheap on purpose - one page and at most two clicks on an app that is already built and served. A preflight that costs
 * enough to be worth disabling is worse than none.
 */
export async function assertResumeWorks(browser, port, options = {}) {
  const route = `/${RESUME_PROBE_ROUTE}`;
  const context = await browser.newContext(options.context ?? {});
  const page = await context.newPage();
  const pageErrors = [];
  const blockedRequests = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
  page.on("requestfailed", (request) => {
    if (request.url().includes("/__resux/runtime/")) {
      blockedRequests.push({ url: request.url(), failure: request.failure()?.errorText ?? "failed" });
    }
  });
  try {
    // Can this browser run the document's own scripts at all? Playwright's own evaluate() works either way, so the
    // answer has to come from the page itself. A page that executes nothing makes every check meaningless, and it is
    // the one case that says nothing about the code.
    await page.setContent("<!doctype html><script>window.__harnessScriptable = 1</script>");
    const scriptable = await page.evaluate(() => window.__harnessScriptable === 1);
    if (!scriptable) {
      throw new HarnessSetupError(
        "resume",
        "this browser ran no page script at all, so a page that ignores a click here says nothing about the code.\n"
          + "JavaScript is disabled for the page, or the browser profile blocks it. Enable it, or do not read this run as a verdict.",
      );
    }
    await page.goto(`http://127.0.0.1:${port}${route}`, { waitUntil: "load" });
    await page.waitForSelector(RESUME_PROBE_SELECTOR, { timeout: 15_000 });
    const before = (await page.textContent(RESUME_PROBE_SELECTOR))?.trim() ?? "";
    const changed = async () => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const now = (await page.textContent(RESUME_PROBE_SELECTOR))?.trim() ?? "";
        if (now !== before) return now;
        await page.waitForTimeout(100);
      }
      return null;
    };
    await page.click(RESUME_PROBE_SELECTOR);
    let after = await changed();
    if (after === null) {
      // The first click may have been the interaction that loads the runtime rather than one it handled: a page in the
      // deferred boot mode wires itself up on that click. A second click separates "slow to attach" from "did not".
      await page.click(RESUME_PROBE_SELECTOR);
      after = await changed();
    }
    if (after !== null) return;
    if (blockedRequests.length > 0) {
      throw new HarnessSetupError(
        "resume",
        "this environment could not fetch the client runtime, so nothing here can be a verdict on the code:\n"
          + blockedRequests.map((entry) => `  ${entry.url} - ${entry.failure}`).join("\n"),
      );
    }
    throw new Error([
      `[browser] the resume preflight failed on ${route}: the page rendered "${before}" and two clicks did not change it.`,
      "The client runtime was reachable from this environment, so this is the app, not the machine.",
      pageErrors.length ? `page errors: ${pageErrors.join(" | ")}` : "no page error and no console error was reported.",
      "No check ran: read this before anything else in this job.",
    ].join("\n"));
  } finally {
    await context.close();
  }
}

/**
 * `playwright-core` is not a dependency of this package: CI installs it with `--no-save` before the browser jobs run, so
 * a clean clone has `npm ci` and no Playwright. Importing it plainly answered that with a module-not-found stack from
 * inside node, which reads like a broken script rather than a missing install step - and the docs now tell a reader to
 * run `npm run test:perf`, which lands exactly there. This says what to install and why, in the same setup-failure shape
 * as the other pre-check failures.
 */
async function loadPlaywrightCore() {
  const specifier = process.env.RESUX_PLAYWRIGHT_CORE ?? "playwright-core";
  try {
    return await import(specifier);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") {
      throw error;
    }
    console.error("[browser] setup failed at playwright: no check ran, so nothing here is a verdict on the code.");
    console.error(
      `Could not import \`${specifier}\`. It is not a dependency of this package, because the browser jobs install it `
      + "separately, so a fresh clone after `npm ci` does not have it. Install it without saving it, so the lockfile is "
      + "left alone:"
    );
    console.error("  npm install --no-save --no-audit --no-fund playwright-core@1.60.0");
    console.error(
      "1.60.0 is the version .github/workflows/ci.yml pins for the browser jobs; a different major may not expose the "
      + "same Chromium launch options. The script also needs a Chrome or Chromium binary, which CHROME_BIN can point at."
    );
    process.exit(HARNESS_SETUP_EXIT_CODE);
  }
}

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
  const { chromium } = await loadPlaywrightCore();
  const chromePath = findChrome();
  if (!chromePath) {
    // Nothing has been built yet, so there is nothing to clean up: report it in the same shape as the steps below.
    console.error(`[browser] setup failed at browser: no check ran, so nothing here is a verdict on the code.`);
    console.error("No Chrome or Chromium found. Set CHROME_BIN to the browser binary these checks should use.");
    process.exit(HARNESS_SETUP_EXIT_CODE);
  }
  const packStarted = Date.now();
  const pack = run(npmExecutable, ["pack"], { cwd: repoRoot, stdio: "pipe" });
  const packElapsedMs = Date.now() - packStarted;
  if (pack.status !== 0) {
    const killed = killedSentence("npm pack", pack.signal, packElapsedMs);
    process.stderr.write(`${killed ? `${killed}\n` : ""}${pack.stderr ?? ""}${pack.stdout ?? ""}`);
    process.exit(pack.status ?? 1);
  }
  const tarballName = (pack.stdout ?? "").split(/\r?\n/).map((line) => line.trim()).findLast(Boolean);
  const tarballPath = path.resolve(repoRoot, tarballName);
  // A fixed name with the process id, not mkdtemp: mkdtemp appends six random characters, and one draw can spell a
  // substring the halal scanner refuses. The build root lands in every server chunk, so a random name made the
  // child-safety rule a coin flip on this harness - on 25 Dec 2026 a draw spelled it, 29 files matched, and the build
  // refused over a directory it had just created. The id keeps two runs apart; it is digits, so it cannot spell a word.
  const tempRoot = path.join(os.tmpdir(), `resux-browser-harness-${process.pid}`);
  await rm(tempRoot, { recursive: true, force: true });
  await mkdir(tempRoot, { recursive: true });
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
    const createStarted = Date.now();
    const create = run(process.execPath, [distCreate, projectName, "--template", template, "--yes", "--no-install"], {
      cwd: tempRoot,
      stdio: "pipe",
    });
    const createElapsedMs = Date.now() - createStarted;
    if (create.status !== 0) {
      throw new HarnessSetupError("scaffold", setupFailureDetail("the scaffold", create, createElapsedMs));
    }
    // The preflight page goes in last, so a caller's own fixture cannot shadow it.
    const probeFiles = options.resumeProbe === false ? files : { ...files, [RESUME_PROBE_FILE]: options.probeSource ?? RESUME_PROBE_SOURCE };
    for (const [relativePath, source] of Object.entries(probeFiles)) {
      const target = path.join(projectRoot, relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, source, "utf8");
    }
    for (const [relativePath, sourcePath] of Object.entries(options.assets ?? {})) {
      const target = path.join(projectRoot, relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(sourcePath, target);
    }
    console.log(`[browser] fixtures: ${Object.keys(probeFiles).join(", ")}`);
    // The port is decided before the build: the app has to state its own origin, because the media endpoints resolve a
    // same-origin source against it. Serving a production build on loopback without that statement is a shape a
    // deployment does not have, and it used to work only because the loopback carve-out was open. The config it is added
    // to is the one on disk - the scaffolded one, which carries the modules, the head links and appName - not a fixture
    // map that may not mention it.
    const port = await getAvailablePort();
    await applySiteUrlToProject(projectRoot, `http://127.0.0.1:${port}`, "browser");

    const cliEntry = installFromTarball(projectRoot, tarballPath);
    runOrFail("resux build", process.execPath, [cliEntry, "build"], projectRoot);
    server = spawn(process.execPath, [path.join(projectRoot, ".output", "server", "index.mjs")], {
      cwd: projectRoot,
      env: { ...env, PORT: String(port), HOST: "127.0.0.1", NITRO_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const logs = [];
    server.stdout.on("data", (chunk) => logs.push(String(chunk)));
    server.stderr.on("data", (chunk) => logs.push(String(chunk)));
    // A server that dies before it answers used to be waited on for the full sixty seconds and then reported as a
    // start failure with whatever it printed - nothing, when it was killed. Track how it stopped and say so.
    const serverStarted = Date.now();
    let stopped = null;
    server.on("exit", (code, signal) => {
      stopped = { code, signal, elapsedMs: Date.now() - serverStarted };
    });
    if (!(await waitForHttp(`http://127.0.0.1:${port}/${readyRoute}`, 60_000, () => stopped))) {
      const how = stopped === null
        ? `the app server did not answer ${readyRoute} within 60s and was still running.`
        : stopped.signal
          ? `the app server was killed by ${stopped.signal} after ${(stopped.elapsedMs / 1000).toFixed(1)}s, before it `
            + `answered ${readyRoute}: it did not fail on its own.`
          : `the app server exited with code ${stopped.code} after ${(stopped.elapsedMs / 1000).toFixed(1)}s, before it `
            + `answered ${readyRoute}.`;
      throw new HarnessSetupError("start", `${how}\n${logs.join("")}`);
    }
    try {
      browser = await chromium.launch({ executablePath: chromePath, args: ["--no-sandbox"] });
    } catch (error) {
      throw new HarnessSetupError("browser launch", error instanceof Error ? error.message : String(error));
    }
    // Before any check runs, prove this environment can resume at all. `resumeProbe: false` exists for the one script
    // whose subject is an app that must not resume (the strict-CSP control): it asserts that itself, and a preflight
    // there would be asserting the opposite of what the case is for.
    if (options.resumeProbe !== false) {
      await assertResumeWorks(browser, port, { context: options.probeContext });
    }
    return { port, browser, close, projectRoot };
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

/**
 * Installs the packed framework into the app without a registry round trip, and returns its CLI entry.
 *
 * A fresh `npm install` resolves every dependency again against the live registry, so a package published mid-run
 * reddens main: on 11 Dec 2025 bare-fs 4.10.0 published at 17:39:04Z and five CI steps failed between 17:39:57 and
 * 17:42:46 on a 404 for its tarball, while the jobs that run `npm ci` against the repo's own lock stayed green. The
 * framework is unpacked from the tarball `npm pack` just wrote and every other package is symlinked out of the repo's
 * node_modules, which the lockfile already pinned. This is the mechanism scripts/halal-builddir-e2e.mjs uses, and it
 * needs no network at all.
 *
 * The build runs the CLI directly rather than `npm run build`, because without an install there is no
 * node_modules/.bin for the script to find. The scaffolded package.json keeps the dependency line the scaffolder
 * wrote; nothing resolves it, so pointing it at the tarball would only be a promise this function does not keep.
 */
function installFromTarball(projectRoot, tarballPath) {
  const modules = path.join(projectRoot, "node_modules");
  const target = path.join(modules, "resuxjs");
  mkdirSync(target, { recursive: true });
  const unpackStarted = Date.now();
  const unpacked = run("tar", ["-xzf", tarballPath, "-C", target, "--strip-components=1"], { stdio: "pipe" });
  const unpackElapsedMs = Date.now() - unpackStarted;
  if (unpacked.status !== 0) {
    const label = `unpacking ${path.basename(tarballPath)}`;
    throw new HarnessSetupError(
      "install",
      `${label} failed\n${setupFailureDetail(label, unpacked, unpackElapsedMs)}`,
    );
  }
  const repoModules = path.join(repoRoot, "node_modules");
  for (const name of readdirSync(repoModules)) {
    if (name === "resuxjs" || name.startsWith(".")) continue;
    const destination = path.join(modules, name);
    if (!existsSync(destination)) symlinkSync(path.join(repoModules, name), destination, "dir");
  }
  const cliEntry = path.join(target, "dist", "bin.js");
  if (!existsSync(cliEntry)) throw new HarnessSetupError("install", "the unpacked framework has no dist/bin.js");
  return cliEntry;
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

/**
 * The sentence a child that never returned normally earns. spawnSync reports status null for a child killed by a
 * signal, so `status !== 0` catches it as a setup failure and the captured output is the only detail - a log that ends
 * mid-sentence, which is what a reader got on 18 Dec when the browser mutation fixture build was killed at mutation 6
 * of 22: chunk sizes, then nothing. The harness knew the build died and said nothing about why.
 *
 * A genuine non-zero exit returns null here: its output is the report, and adding a sentence to it would change what a
 * real failure looks like.
 */
export function killedSentence(label, signal, elapsedMs) {
  if (!signal) return null;
  const seconds = (elapsedMs / 1000).toFixed(1);
  return `${label} was killed by ${signal} after ${seconds}s. It did not fail on its own: something outside it stopped `
    + "it, and the runner's memory or time limit is the usual cause.";
}

/**
 * What a failed setup step reports. The output is always there, in full; a killed child gets the sentence above it.
 */
export function setupFailureDetail(label, result, elapsedMs) {
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const killed = killedSentence(label, result.signal, elapsedMs);
  return killed ? `${killed}\n${output}` : output;
}

function runOrFail(label, command, args, cwd) {
  // Captured rather than inherited: the reason a nested install died is in the child's stderr, and a caller that only
  // gets an exit code reports a mutation that never ran as a mutation that did not go red.
  const started = Date.now();
  const result = run(command, args, { cwd, stdio: "pipe" });
  const elapsedMs = Date.now() - started;
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    throw new HarnessSetupError(label, setupFailureDetail(label, result, elapsedMs));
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

async function waitForHttp(url, timeoutMs, stopped = () => null) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    // Nothing will answer on that port once the child behind it is gone, so a dead server is answered at once rather
    // than after the timeout.
    if (stopped()) return false;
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
